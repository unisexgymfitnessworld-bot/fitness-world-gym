alter table public.members
  add column if not exists email text,
  add column if not exists email_receipt_opt_in boolean not null default false,
  add column if not exists sms_receipt_opt_in boolean not null default false,
  add column if not exists email_receipt_consent_at timestamptz,
  add column if not exists sms_receipt_consent_at timestamptz;

alter table public.members
  drop constraint if exists members_email_receipt_address_check,
  drop constraint if exists members_email_receipt_opt_in_check;
alter table public.members
  add constraint members_email_receipt_address_check check (
    email is null or (email = lower(btrim(email)) and email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
  );
alter table public.members
  add constraint members_email_receipt_opt_in_check check (not email_receipt_opt_in or email is not null);

create or replace function public.reset_contact_consent_on_phone_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.sms_reminder_opt_in := false;
  new.whatsapp_reminder_opt_in := false;
  new.whatsapp_receipt_opt_in := false;
  new.sms_receipt_opt_in := false;
  new.sms_reminder_consent_at := null;
  new.whatsapp_reminder_consent_at := null;
  new.sms_receipt_consent_at := null;
  return new;
end;
$$;

create or replace function public.reset_member_email_receipt_consent()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.email := nullif(lower(btrim(new.email)), '');
  if old.email is distinct from new.email then
    new.email_receipt_opt_in := false;
    new.email_receipt_consent_at := null;
  end if;
  return new;
end;
$$;

create trigger reset_member_email_receipt_consent
before update of email on public.members
for each row when (old.email is distinct from new.email)
execute function public.reset_member_email_receipt_consent();
revoke all on function public.reset_member_email_receipt_consent() from public, anon, authenticated, service_role;

create function public.stamp_member_receipt_consent()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.email := nullif(lower(btrim(new.email)), '');
  if new.email_receipt_opt_in then
    if tg_op = 'INSERT' then
      new.email_receipt_consent_at := now();
    elsif not old.email_receipt_opt_in or old.email is distinct from new.email or old.email_receipt_consent_at is null then
      new.email_receipt_consent_at := now();
    else
      new.email_receipt_consent_at := old.email_receipt_consent_at;
    end if;
  else
    new.email_receipt_consent_at := null;
  end if;
  if new.sms_receipt_opt_in then
    if tg_op = 'INSERT' then
      new.sms_receipt_consent_at := now();
    elsif not old.sms_receipt_opt_in or old.phone is distinct from new.phone or old.sms_receipt_consent_at is null then
      new.sms_receipt_consent_at := now();
    else
      new.sms_receipt_consent_at := old.sms_receipt_consent_at;
    end if;
  else
    new.sms_receipt_consent_at := null;
  end if;
  return new;
end;
$$;

create trigger stamp_member_receipt_consent
before insert or update of email, email_receipt_opt_in, phone, sms_receipt_opt_in on public.members
for each row execute function public.stamp_member_receipt_consent();
revoke all on function public.stamp_member_receipt_consent() from public, anon, authenticated, service_role;

create table public.payment_receipt_channel_deliveries (
  delivery_id uuid primary key default extensions.gen_random_uuid(),
  receipt_id uuid not null references public.payment_receipts(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  channel text not null check (channel in ('email', 'sms')),
  recipient text not null,
  subject text not null,
  message_body text not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'unknown', 'skipped')),
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  provider_request_id text,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (receipt_id, channel)
);

create index payment_receipt_channel_deliveries_due
  on public.payment_receipt_channel_deliveries (next_attempt_at, created_at, delivery_id)
  where status in ('pending', 'sending');

alter table public.payment_receipt_channel_deliveries enable row level security;
revoke all on public.payment_receipt_channel_deliveries from public, anon, authenticated, service_role;
grant select on public.payment_receipt_channel_deliveries to service_role;

create function public.queue_member_receipt_channel_deliveries()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.members%rowtype;
  shared_contact boolean;
  body text;
  subject_line text;
begin
  select * into target from public.members
  where id = new.member_id and owner_user_id = new.owner_user_id;
  if not found or target.status = 'Deleted' then
    return new;
  end if;

  body := format(
    'Fitness World payment receipt%1$sMember: %2$s%1$sReceipt: %3$s%1$sAmount received: ₹%4$s%1$sPaid on: %5$s%1$sMethod: %6$s',
    chr(10), target.name, new.receipt_no, new.amount, new.paid_on, new.method
  );
  subject_line := 'Fitness World payment receipt ' || new.receipt_no;

  if target.email_receipt_opt_in and target.email is not null then
    select exists (
      select from public.members other
      where other.owner_user_id = target.owner_user_id and other.email = target.email
        and other.id <> target.id and other.status <> 'Deleted'
    ) into shared_contact;
    insert into public.payment_receipt_channel_deliveries (
      receipt_id, owner_user_id, member_id, channel, recipient, subject, message_body, status, last_error_code
    ) values (
      new.id, new.owner_user_id, target.id, 'email', target.email, subject_line, body,
      case when shared_contact then 'skipped' else 'pending' end,
      case when shared_contact then 'RECEIPT_SHARED_CONTACT' end
    ) on conflict (receipt_id, channel) do nothing;
  end if;

  if target.sms_receipt_opt_in then
    select exists (
      select from public.members other
      where other.owner_user_id = target.owner_user_id and other.phone = target.phone
        and other.id <> target.id and other.status <> 'Deleted'
    ) into shared_contact;
    insert into public.payment_receipt_channel_deliveries (
      receipt_id, owner_user_id, member_id, channel, recipient, subject, message_body, status, last_error_code
    ) values (
      new.id, new.owner_user_id, target.id, 'sms', target.phone, subject_line, body,
      case when shared_contact then 'skipped' else 'pending' end,
      case when shared_contact then 'RECEIPT_SHARED_CONTACT' end
    ) on conflict (receipt_id, channel) do nothing;
  end if;
  return new;
end;
$$;

revoke all on function public.queue_member_receipt_channel_deliveries() from public, anon, authenticated, service_role;
create trigger queue_member_receipt_channel_deliveries
after insert on public.payment_receipts
for each row execute function public.queue_member_receipt_channel_deliveries();

create function public.claim_payment_receipt_channel_deliveries(p_limit integer, p_channels text[])
returns table (delivery_id uuid, lease_token uuid, channel text, recipient text, subject text, message_body text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_channels is null or exists (
    select from unnest(p_channels) as requested(channel_name)
    where requested.channel_name not in ('email', 'sms')
  ) then
    raise exception 'INVALID_RECEIPT_DELIVERY_CHANNEL';
  end if;

  update public.payment_receipt_channel_deliveries as delivery
  set status = 'unknown',
      last_error_code = 'RECEIPT_DELIVERY_RESULT_UNKNOWN',
      lease_token = null, lease_expires_at = null, updated_at = now()
  where (delivery.status = 'sending' and delivery.lease_expires_at <= now())
    or (delivery.status = 'pending' and delivery.attempt_count > 0
      and delivery.created_at < now() - interval '23 hours');

  update public.payment_receipt_channel_deliveries as delivery
  set status = case when delivery.status = 'sending' then 'unknown' else 'skipped' end,
      last_error_code = case when delivery.status = 'sending' then 'RECEIPT_DELIVERY_RESULT_UNKNOWN' else 'RECEIPT_RECIPIENT_CHANGED' end,
      lease_token = null, lease_expires_at = null, updated_at = now()
  where (delivery.status = 'pending' or (delivery.status = 'sending' and delivery.lease_expires_at <= now()))
    and not exists (
      select from public.members target
      where target.id = delivery.member_id and target.owner_user_id = delivery.owner_user_id
        and target.status <> 'Deleted'
        and ((delivery.channel = 'email' and target.email_receipt_opt_in and target.email = delivery.recipient)
          or (delivery.channel = 'sms' and target.sms_receipt_opt_in and target.phone = delivery.recipient))
        and not exists (
          select from public.members other
          where other.owner_user_id = target.owner_user_id and other.id <> target.id and other.status <> 'Deleted'
            and ((delivery.channel = 'email' and other.email = target.email)
              or (delivery.channel = 'sms' and other.phone = target.phone))
        )
    );

  return query
  with due as (
    select d.delivery_id
    from public.payment_receipt_channel_deliveries d
    where d.channel = any(p_channels)
      and d.status = 'pending' and d.next_attempt_at <= now()
    order by d.next_attempt_at, d.created_at, d.delivery_id
    limit greatest(0, least(coalesce(p_limit, 5), 20))
    for update skip locked
  )
  update public.payment_receipt_channel_deliveries d
  set status = 'sending', attempt_count = d.attempt_count + 1,
      lease_token = extensions.gen_random_uuid(), lease_expires_at = now() + interval '10 minutes',
      updated_at = now()
  from due
  where d.delivery_id = due.delivery_id
  returning d.delivery_id, d.lease_token, d.channel, d.recipient, d.subject, d.message_body;
end;
$$;

create function public.finish_payment_receipt_channel_delivery(
  p_delivery_id uuid, p_lease_token uuid, p_status text, p_provider_request_id text, p_error_code text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status is null or p_status not in ('sent', 'pending', 'failed', 'unknown') then
    raise exception 'INVALID_RECEIPT_DELIVERY_STATUS';
  end if;
  update public.payment_receipt_channel_deliveries d
  set status = p_status,
      provider_request_id = case when p_status = 'sent' then left(p_provider_request_id, 200) end,
      last_error_code = case when p_status <> 'sent' then left(p_error_code, 80) end,
      next_attempt_at = now() + case when p_status = 'pending'
        then make_interval(mins => least(360, 5 * power(2, least(d.attempt_count - 1, 6))::integer))
        else interval '0 minutes' end,
      lease_token = null, lease_expires_at = null, updated_at = now()
  where d.delivery_id = p_delivery_id and d.lease_token = p_lease_token and d.status = 'sending';
  return found;
end;
$$;

revoke all on function public.claim_payment_receipt_channel_deliveries(integer, text[]) from public, anon, authenticated;
revoke all on function public.finish_payment_receipt_channel_delivery(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.claim_payment_receipt_channel_deliveries(integer, text[]) to service_role;
grant execute on function public.finish_payment_receipt_channel_delivery(uuid, uuid, text, text, text) to service_role;

create or replace function public.create_members_atomic(
  p_owner_user_id uuid,
  p_members jsonb,
  p_paid_on date,
  p_receipt_nos text[]
)
returns setof public.members
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_input jsonb;
  member_row public.members%rowtype;
  receipt_no text;
  row_index integer := 0;
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;
  if p_members is null or jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) = 0 then
    raise exception 'MEMBER_INPUT_REQUIRED' using errcode = 'P0001';
  end if;

  for member_input in select value from jsonb_array_elements(p_members) as items(value)
  loop
    row_index := row_index + 1;
    insert into public.members (
      name, phone, email, age, gender, join_date, weight_kg, height_cm,
      goal, goal_other, health_problem, special_instruction,
      warmup_exercises, flexibility_training, cardio_training,
      plan_type, membership_start, membership_due, fees_amount,
      payment_status, status, avatar, training_type, address,
      partial_paid_amount, opening_balance_amount, balance_amount, owner_user_id,
      sms_reminder_opt_in, whatsapp_reminder_opt_in, whatsapp_receipt_opt_in,
      sms_receipt_opt_in, email_receipt_opt_in
    ) values (
      member_input->>'name', member_input->>'phone', nullif(lower(btrim(member_input->>'email')), ''),
      (member_input->>'age')::integer,
      member_input->>'gender', (member_input->>'join_date')::date,
      (member_input->>'weight_kg')::numeric, (member_input->>'height_cm')::numeric,
      member_input->>'goal', nullif(member_input->>'goal_other', ''),
      nullif(member_input->>'health_problem', ''), nullif(member_input->>'special_instruction', ''),
      nullif(member_input->>'warmup_exercises', ''), nullif(member_input->>'flexibility_training', ''),
      nullif(member_input->>'cardio_training', ''), member_input->>'plan_type',
      (member_input->>'membership_start')::date, (member_input->>'membership_due')::date,
      (member_input->>'fees_amount')::numeric, member_input->>'payment_status',
      member_input->>'status', nullif(member_input->>'avatar', ''),
      member_input->>'training_type', coalesce(member_input->>'address', ''),
      coalesce((member_input->>'partial_paid_amount')::numeric, 0), 0,
      coalesce((member_input->>'balance_amount')::numeric, 0), p_owner_user_id,
      coalesce((member_input->>'sms_reminder_opt_in')::boolean, false),
      coalesce((member_input->>'whatsapp_reminder_opt_in')::boolean, false),
      coalesce((member_input->>'whatsapp_receipt_opt_in')::boolean, false),
      coalesce((member_input->>'sms_receipt_opt_in')::boolean, false),
      coalesce((member_input->>'email_receipt_opt_in')::boolean, false)
    ) returning * into member_row;

    if member_row.partial_paid_amount > 0 then
      receipt_no := coalesce(
        p_receipt_nos[row_index],
        'FW-R-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS') || '-' || upper(substr(gen_random_uuid()::text, 1, 4))
      );
      insert into public.payment_receipts (
        member_id, owner_user_id, receipt_no, paid_on, amount, method, note
      ) values (
        member_row.id, p_owner_user_id, receipt_no, p_paid_on,
        member_row.partial_paid_amount,
        coalesce(nullif(member_input->>'initial_payment_method', ''), 'Cash'),
        'Initial membership payment'
      );
    end if;
    return next member_row;
  end loop;
  return;
end;
$$;

revoke all on function public.create_members_atomic(uuid, jsonb, date, text[]) from public, anon, authenticated;
grant execute on function public.create_members_atomic(uuid, jsonb, date, text[]) to service_role;

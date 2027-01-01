alter table public.members
  add column if not exists whatsapp_receipt_opt_in boolean not null default false;

create function public.reset_contact_consent_on_phone_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.sms_reminder_opt_in := false;
  new.whatsapp_reminder_opt_in := false;
  new.whatsapp_receipt_opt_in := false;
  return new;
end;
$$;

revoke all on function public.reset_contact_consent_on_phone_change() from public, anon, authenticated;

create trigger reset_contact_consent_on_phone_change
before update of phone on public.members
for each row when (old.phone is distinct from new.phone)
execute function public.reset_contact_consent_on_phone_change();

create table public.payment_receipt_deliveries (
  receipt_id uuid primary key references public.payment_receipts(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  recipient_phone text not null,
  message_body text not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'unknown', 'skipped')),
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  provider_request_id text,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index payment_receipt_deliveries_due
  on public.payment_receipt_deliveries (next_attempt_at, created_at)
  where status in ('pending', 'sending');

alter table public.payment_receipt_deliveries enable row level security;
revoke all on public.payment_receipt_deliveries from public, anon, authenticated, service_role;
grant select on public.payment_receipt_deliveries to service_role;

create function public.queue_payment_receipt_delivery()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.members%rowtype;
  shared_phone boolean;
begin
  select * into target from public.members
  where id = new.member_id and owner_user_id = new.owner_user_id;
  if not found or target.status = 'Deleted' or not target.whatsapp_receipt_opt_in then
    return new;
  end if;

  select exists (
    select from public.members other
    where other.owner_user_id = target.owner_user_id and other.phone = target.phone
      and other.id <> target.id and other.status <> 'Deleted'
  ) into shared_phone;

  insert into public.payment_receipt_deliveries
    (receipt_id, owner_user_id, member_id, recipient_phone, message_body, status, last_error_code)
  values (
    new.id, new.owner_user_id, new.member_id, target.phone,
    format('Fitness World payment receipt %s%sPayment received: ₹%s on %s (%s).',
      new.receipt_no, chr(10), new.amount, new.paid_on, new.method),
    case when shared_phone then 'skipped' else 'pending' end,
    case when shared_phone then 'RECEIPT_SHARED_PHONE' end
  );
  return new;
end;
$$;

revoke all on function public.queue_payment_receipt_delivery() from public, anon, authenticated, service_role;

create trigger queue_payment_receipt_delivery
after insert on public.payment_receipts
for each row execute function public.queue_payment_receipt_delivery();

create function public.claim_payment_receipt_deliveries(p_limit integer)
returns table (delivery_id uuid, lease_token uuid, recipient_phone text, message_body text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- An expired lease is retried with the original immutable message and key.
  -- Only the self-hosted gateway, which persists that key, dispatches this queue.
  update public.payment_receipt_deliveries as delivery
  set status = case when delivery.status = 'sending' then 'unknown' else 'failed' end,
      last_error_code = case when delivery.status = 'sending' then 'RECEIPT_DELIVERY_RESULT_UNKNOWN' else 'RECEIPT_DELIVERY_EXPIRED' end,
      lease_token = null, lease_expires_at = null, updated_at = now()
  where delivery.status in ('pending', 'sending')
    and delivery.created_at < now() - interval '7 days'
    and (delivery.status = 'pending' or delivery.lease_expires_at <= now());

  update public.payment_receipt_deliveries as delivery
  set status = case when delivery.status = 'sending' then 'unknown' else 'skipped' end,
      last_error_code = case when delivery.status = 'sending' then 'RECEIPT_DELIVERY_RESULT_UNKNOWN' else 'RECEIPT_RECIPIENT_CHANGED' end,
      lease_token = null, lease_expires_at = null, updated_at = now()
  where (delivery.status = 'pending' or (delivery.status = 'sending' and delivery.lease_expires_at <= now()))
    and not exists (
      select from public.members target
      where target.id = delivery.member_id and target.owner_user_id = delivery.owner_user_id
        and target.status <> 'Deleted' and target.whatsapp_receipt_opt_in and target.phone = delivery.recipient_phone
        and not exists (
          select from public.members other
          where other.owner_user_id = target.owner_user_id and other.phone = target.phone
            and other.id <> target.id and other.status <> 'Deleted'
        )
    );

  return query
  with due as (
    select d.receipt_id
    from public.payment_receipt_deliveries d
    where (d.status = 'pending' and d.next_attempt_at <= now())
       or (d.status = 'sending' and d.lease_expires_at <= now())
    order by d.next_attempt_at, d.created_at, d.receipt_id
    limit greatest(0, least(coalesce(p_limit, 5), 10))
    for update skip locked
  )
  update public.payment_receipt_deliveries d
  set status = 'sending', attempt_count = d.attempt_count + 1,
      lease_token = extensions.gen_random_uuid(), lease_expires_at = now() + interval '10 minutes',
      updated_at = now()
  from due
  where d.receipt_id = due.receipt_id
  returning d.receipt_id, d.lease_token, d.recipient_phone, d.message_body;
end;
$$;

create function public.finish_payment_receipt_delivery(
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

  update public.payment_receipt_deliveries d
  set status = p_status, provider_request_id = case when p_status = 'sent' then left(p_provider_request_id, 200) end,
      last_error_code = case when p_status <> 'sent' then left(p_error_code, 80) end,
      next_attempt_at = now() + case when p_status = 'pending'
        then make_interval(mins => least(360, 5 * power(2, least(d.attempt_count - 1, 6))::integer))
        else interval '0 minutes' end,
      lease_token = null, lease_expires_at = null, updated_at = now()
  where d.receipt_id = p_delivery_id and d.lease_token = p_lease_token and d.status = 'sending';
  return found;
end;
$$;

revoke all on function public.claim_payment_receipt_deliveries(integer) from public, anon, authenticated;
revoke all on function public.finish_payment_receipt_delivery(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.claim_payment_receipt_deliveries(integer) to service_role;
grant execute on function public.finish_payment_receipt_delivery(uuid, uuid, text, text, text) to service_role;

-- Initial payment and receipt consent are saved in the same transaction.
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
      name, phone, age, gender, join_date, weight_kg, height_cm,
      goal, goal_other, health_problem, special_instruction,
      warmup_exercises, flexibility_training, cardio_training,
      plan_type, membership_start, membership_due, fees_amount,
      payment_status, status, avatar, training_type, address,
      partial_paid_amount, opening_balance_amount, balance_amount, owner_user_id,
      sms_reminder_opt_in, whatsapp_reminder_opt_in, whatsapp_receipt_opt_in
    ) values (
      member_input->>'name', member_input->>'phone', (member_input->>'age')::integer,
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
      coalesce((member_input->>'whatsapp_receipt_opt_in')::boolean, false)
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

revoke all on function public.create_members_atomic(uuid, jsonb, date, text[])
  from public, anon, authenticated;
grant execute on function public.create_members_atomic(uuid, jsonb, date, text[])
  to service_role;

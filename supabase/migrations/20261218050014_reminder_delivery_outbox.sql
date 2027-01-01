-- Make automated reminder consent explicit and dispatch notifications through an
-- owner-scoped, idempotent outbox. Existing members are opted out until their
-- trainer records permission in the member form.
alter table public.members
  add column if not exists sms_reminder_opt_in boolean not null default false,
  add column if not exists whatsapp_reminder_opt_in boolean not null default false,
  add column if not exists sms_reminder_consent_at timestamptz,
  add column if not exists whatsapp_reminder_consent_at timestamptz;

create table if not exists public.notification_consent_events (
  id uuid primary key default extensions.gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  channel text not null check (channel in ('sms', 'whatsapp')),
  opted_in boolean not null,
  recorded_by_user_id uuid not null references auth.users(id),
  occurred_at timestamptz not null default now()
);

create index if not exists idx_notification_consent_member
  on public.notification_consent_events (owner_user_id, member_id, occurred_at desc);
alter table public.notification_consent_events enable row level security;
revoke all privileges on table public.notification_consent_events from public, anon, authenticated, service_role;

create or replace function public.set_member_reminder_consent_timestamps()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.sms_reminder_consent_at := case when new.sms_reminder_opt_in then now() else null end;
    new.whatsapp_reminder_consent_at := case when new.whatsapp_reminder_opt_in then now() else null end;
  else
    if new.sms_reminder_opt_in is distinct from old.sms_reminder_opt_in then
      new.sms_reminder_consent_at := case when new.sms_reminder_opt_in then now() else null end;
    end if;
    if new.whatsapp_reminder_opt_in is distinct from old.whatsapp_reminder_opt_in then
      new.whatsapp_reminder_consent_at := case when new.whatsapp_reminder_opt_in then now() else null end;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.record_member_reminder_consent_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.owner_user_id is not null and new.sms_reminder_opt_in then
      insert into public.notification_consent_events (owner_user_id, member_id, channel, opted_in, recorded_by_user_id)
      values (new.owner_user_id, new.id, 'sms', true, new.owner_user_id);
    end if;
    if new.owner_user_id is not null and new.whatsapp_reminder_opt_in then
      insert into public.notification_consent_events (owner_user_id, member_id, channel, opted_in, recorded_by_user_id)
      values (new.owner_user_id, new.id, 'whatsapp', true, new.owner_user_id);
    end if;
  else
    if new.sms_reminder_opt_in is distinct from old.sms_reminder_opt_in then
      if new.owner_user_id is not null then
        insert into public.notification_consent_events (owner_user_id, member_id, channel, opted_in, recorded_by_user_id)
        values (new.owner_user_id, new.id, 'sms', new.sms_reminder_opt_in, new.owner_user_id);
      end if;
    end if;
    if new.whatsapp_reminder_opt_in is distinct from old.whatsapp_reminder_opt_in then
      if new.owner_user_id is not null then
        insert into public.notification_consent_events (owner_user_id, member_id, channel, opted_in, recorded_by_user_id)
        values (new.owner_user_id, new.id, 'whatsapp', new.whatsapp_reminder_opt_in, new.owner_user_id);
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists set_member_reminder_consent_timestamps on public.members;
create trigger set_member_reminder_consent_timestamps
before insert or update of sms_reminder_opt_in, whatsapp_reminder_opt_in on public.members
for each row execute function public.set_member_reminder_consent_timestamps();

drop trigger if exists record_member_reminder_consent_event on public.members;
create trigger record_member_reminder_consent_event
after insert or update of sms_reminder_opt_in, whatsapp_reminder_opt_in on public.members
for each row execute function public.record_member_reminder_consent_event();

create table if not exists public.notification_deliveries (
  id uuid primary key default extensions.gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  reminder_type text not null check (reminder_type in ('renewal_3day', 'renewal_due')),
  channel text not null check (channel in ('sms', 'whatsapp')),
  scheduled_for date not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'unknown')),
  attempt_count integer not null default 0 check (attempt_count between 0 and 3),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  provider_request_id text check (provider_request_id is null or length(provider_request_id) <= 200),
  last_error_code text check (last_error_code is null or length(last_error_code) <= 80),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by_user_id uuid references auth.users(id),
  unique (owner_user_id, member_id, reminder_type, channel, scheduled_for)
);

create index if not exists idx_notification_deliveries_retry
  on public.notification_deliveries (next_attempt_at, created_at)
  where status in ('pending', 'failed');
create index if not exists idx_notification_deliveries_owner_status
  on public.notification_deliveries (owner_user_id, status, updated_at desc);
create index if not exists idx_notification_deliveries_unreviewed
  on public.notification_deliveries (owner_user_id, updated_at desc)
  where reviewed_at is null and status in ('failed', 'unknown');

alter table public.notification_deliveries enable row level security;
revoke all privileges on table public.notification_deliveries from public, anon, authenticated, service_role;

create or replace function public.list_notification_delivery_issues(p_owner_user_id uuid)
returns table (
  delivery_id uuid,
  member_id uuid,
  reminder_type text,
  channel text,
  scheduled_for date,
  status text,
  attempt_count integer,
  next_attempt_at timestamptz,
  last_error_code text,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;
  return query
    select delivery.id, delivery.member_id, delivery.reminder_type, delivery.channel,
      delivery.scheduled_for, delivery.status, delivery.attempt_count, delivery.next_attempt_at,
      delivery.last_error_code, delivery.updated_at
    from public.notification_deliveries as delivery
    where delivery.owner_user_id = p_owner_user_id
      and delivery.status in ('failed', 'unknown')
      and delivery.reviewed_at is null
    order by delivery.updated_at desc
    limit 50;
end;
$$;

revoke all on function public.list_notification_delivery_issues(uuid)
  from public, anon, authenticated;
grant execute on function public.list_notification_delivery_issues(uuid)
  to service_role;

create or replace function public.review_notification_delivery_issue(
  p_owner_user_id uuid,
  p_delivery_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if p_owner_user_id is null or p_delivery_id is null then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;
  update public.notification_deliveries as delivery
  set reviewed_at = now(),
      reviewed_by_user_id = p_owner_user_id,
      updated_at = now()
  where delivery.id = p_delivery_id
    and delivery.owner_user_id = p_owner_user_id
    and delivery.status in ('failed', 'unknown')
    and delivery.reviewed_at is null;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

revoke all on function public.review_notification_delivery_issue(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.review_notification_delivery_issue(uuid, uuid)
  to service_role;

create or replace function public.claim_notification_delivery(
  p_owner_user_id uuid,
  p_member_id uuid,
  p_reminder_type text,
  p_channel text,
  p_scheduled_for date
)
returns table (delivery_id uuid, lease_token uuid, attempt_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.members%rowtype;
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;
  if p_reminder_type is null or p_channel is null or
     p_reminder_type not in ('renewal_3day', 'renewal_due') or p_channel not in ('sms', 'whatsapp') then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;

  select * into member_row
  from public.members
  where id = p_member_id and owner_user_id = p_owner_user_id
  for update;
  if not found or member_row.status = 'Deleted' then
    return;
  end if;
  if p_reminder_type = 'renewal_3day' and
     (member_row.status <> 'Active' or member_row.membership_due <> p_scheduled_for + 3) then
    return;
  end if;
  if p_reminder_type = 'renewal_due' and
     (member_row.status not in ('Active', 'Expired') or member_row.membership_due <> p_scheduled_for) then
    return;
  end if;
  if (p_channel = 'sms' and not member_row.sms_reminder_opt_in) or
     (p_channel = 'whatsapp' and not member_row.whatsapp_reminder_opt_in) then
    return;
  end if;

  insert into public.notification_deliveries (
    owner_user_id, member_id, reminder_type, channel, scheduled_for
  ) values (
    p_owner_user_id, p_member_id, p_reminder_type, p_channel, p_scheduled_for
  ) on conflict (owner_user_id, member_id, reminder_type, channel, scheduled_for) do nothing;

  -- An expired lease means the provider outcome is ambiguous. Do not resend it
  -- automatically: that could duplicate a message already accepted upstream.
  update public.notification_deliveries as delivery
  set status = 'unknown',
      lease_token = null,
      lease_expires_at = null,
      last_error_code = 'DELIVERY_RESULT_UNKNOWN',
      updated_at = now()
  where delivery.owner_user_id = p_owner_user_id
    and delivery.member_id = p_member_id
    and delivery.reminder_type = p_reminder_type
    and delivery.channel = p_channel
    and delivery.scheduled_for = p_scheduled_for
    and delivery.status = 'sending'
    and delivery.lease_expires_at <= now();

  return query
  update public.notification_deliveries as delivery
  set status = 'sending',
      attempt_count = delivery.attempt_count + 1,
      lease_token = extensions.gen_random_uuid(),
      lease_expires_at = now() + interval '10 minutes',
      next_attempt_at = now(),
      last_error_code = null,
      updated_at = now()
  where delivery.owner_user_id = p_owner_user_id
    and delivery.member_id = p_member_id
    and delivery.reminder_type = p_reminder_type
    and delivery.channel = p_channel
    and delivery.scheduled_for = p_scheduled_for
    and delivery.attempt_count < 3
    and (
      delivery.status = 'pending'
      or (delivery.status = 'failed' and delivery.next_attempt_at <= now())
    )
  returning delivery.id, delivery.lease_token, delivery.attempt_count;
end;
$$;

create or replace function public.finish_notification_delivery(
  p_delivery_id uuid,
  p_lease_token uuid,
  p_succeeded boolean,
  p_provider_request_id text default null,
  p_error_code text default null,
  p_ambiguous boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if p_delivery_id is null or p_lease_token is null or p_succeeded is null or p_ambiguous is null then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;
  if p_provider_request_id is not null and length(p_provider_request_id) > 200 then
    p_provider_request_id := left(p_provider_request_id, 200);
  end if;
  if p_error_code is not null and length(p_error_code) > 80 then
    p_error_code := left(p_error_code, 80);
  end if;

  update public.notification_deliveries as delivery
  set status = case when p_succeeded then 'sent' when p_ambiguous then 'unknown' else 'failed' end,
      provider_request_id = case when p_succeeded then p_provider_request_id else null end,
      sent_at = case when p_succeeded then now() else null end,
      last_error_code = case
        when p_succeeded then null
        when p_ambiguous then 'DELIVERY_RESULT_UNKNOWN'
        else coalesce(p_error_code, 'PROVIDER_SEND_FAILED')
      end,
      next_attempt_at = case
        when p_succeeded or p_ambiguous or delivery.attempt_count >= 3 then now()
        when delivery.attempt_count = 1 then now() + interval '5 minutes'
        else now() + interval '30 minutes'
      end,
      lease_token = null,
      lease_expires_at = null,
      updated_at = now()
  where delivery.id = p_delivery_id
    and delivery.lease_token = p_lease_token
    and delivery.status = 'sending';
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

revoke all on function public.claim_notification_delivery(uuid, uuid, text, text, date)
  from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(uuid, uuid, text, text, date)
  to service_role;
revoke all on function public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean)
  to service_role;

-- Keep the existing atomic create path and receipt semantics while persisting
-- each couple member's separate reminder permissions.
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
      sms_reminder_opt_in, whatsapp_reminder_opt_in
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
      coalesce((member_input->>'whatsapp_reminder_opt_in')::boolean, false)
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
  to service_role;;

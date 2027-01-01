-- Keep reminder work recoverable across gateway restarts and outages. WhatsApp
-- retries carry the same outbox ID into the gateway's persistent dedupe ledger.
alter table public.notification_deliveries
  drop constraint if exists notification_deliveries_attempt_count_check;

alter table public.notification_deliveries
  add constraint notification_deliveries_attempt_count_check
  check (attempt_count >= 0);

-- Earlier versions stopped retrying after three definite failures. Move recent,
-- unreviewed failures back into the durable queue so the new dispatcher can
-- catch them up without creating another idempotency key.
update public.notification_deliveries
set status = 'pending',
    next_attempt_at = now(),
    lease_token = null,
    lease_expires_at = null,
    updated_at = now()
where status = 'failed'
  and reviewed_at is null
  and scheduled_for between (now() at time zone 'Asia/Kolkata')::date - 7
      and (now() at time zone 'Asia/Kolkata')::date;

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
  today_ist date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;
  if p_scheduled_for is null or p_scheduled_for > today_ist or p_scheduled_for < today_ist - 7 or
     p_reminder_type is null or p_channel is null or
     p_reminder_type not in ('renewal_3day', 'renewal_due') or p_channel not in ('sms', 'whatsapp') then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;

  select * into member_row
  from public.members
  where id = p_member_id and owner_user_id = p_owner_user_id
  for update;
  if not found or member_row.status not in ('Active', 'Expired') then
    return;
  end if;
  if p_reminder_type = 'renewal_3day' and member_row.membership_due <> p_scheduled_for + 3 then
    return;
  end if;
  if p_reminder_type = 'renewal_due' and member_row.membership_due <> p_scheduled_for then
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

  -- SMS providers do not accept the gateway idempotency key, so an expired SMS
  -- lease stays unknown. WhatsApp can safely query/replay the same key.
  update public.notification_deliveries as delivery
  set status = case when delivery.channel = 'whatsapp' then 'pending' else 'unknown' end,
      lease_token = null,
      lease_expires_at = null,
      last_error_code = case when delivery.channel = 'whatsapp' then 'DELIVERY_RETRY_AFTER_LEASE' else 'DELIVERY_RESULT_UNKNOWN' end,
      next_attempt_at = now(),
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
    and delivery.status = 'pending'
    and delivery.next_attempt_at <= now()
  returning delivery.id, delivery.lease_token, delivery.attempt_count;
end;
$$;

drop function if exists public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean);
create function public.finish_notification_delivery(
  p_delivery_id uuid,
  p_lease_token uuid,
  p_succeeded boolean,
  p_provider_request_id text,
  p_error_code text,
  p_ambiguous boolean,
  p_retryable boolean
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if p_delivery_id is null or p_lease_token is null or p_succeeded is null or
     p_ambiguous is null or p_retryable is null then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;
  if p_provider_request_id is not null and length(p_provider_request_id) > 200 then
    p_provider_request_id := left(p_provider_request_id, 200);
  end if;
  if p_error_code is not null and p_error_code !~ '^[A-Z0-9_]{1,80}$' then
    p_error_code := 'PROVIDER_SEND_FAILED';
  end if;

  update public.notification_deliveries as delivery
  set status = case
        when p_succeeded then 'sent'
        when p_ambiguous then 'unknown'
        when p_retryable then 'pending'
        else 'failed'
      end,
      provider_request_id = case when p_succeeded then p_provider_request_id else null end,
      sent_at = case when p_succeeded then now() else null end,
      last_error_code = case
        when p_succeeded then null
        when p_ambiguous then 'DELIVERY_RESULT_UNKNOWN'
        else coalesce(p_error_code, 'PROVIDER_SEND_FAILED')
      end,
      next_attempt_at = case
        when p_retryable and not p_succeeded and not p_ambiguous then
          now() + make_interval(mins => least(360, 5 * power(2, least(delivery.attempt_count - 1, 6))::integer))
        else now()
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

-- Keep the previous six-argument RPC usable during a rolling Worker deploy.
create or replace function public.finish_notification_delivery(
  p_delivery_id uuid,
  p_lease_token uuid,
  p_succeeded boolean,
  p_provider_request_id text default null,
  p_error_code text default null,
  p_ambiguous boolean default false
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select public.finish_notification_delivery(
    p_delivery_id, p_lease_token, p_succeeded, p_provider_request_id,
    p_error_code, p_ambiguous, false
  );
$$;

revoke all on function public.claim_notification_delivery(uuid, uuid, text, text, date)
  from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(uuid, uuid, text, text, date)
  to service_role;
revoke all on function public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean, boolean)
  to service_role;
revoke all on function public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.finish_notification_delivery(uuid, uuid, boolean, text, text, boolean)
  to service_role;

create table if not exists public.notification_message_events (
  id uuid primary key default extensions.gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  channel text not null check (channel in ('sms', 'whatsapp')),
  outcome text not null check (outcome in ('sent', 'failed', 'unknown')),
  provider_request_id text check (provider_request_id is null or length(provider_request_id) <= 200),
  error_code text check (error_code is null or error_code ~ '^[A-Z0-9_]{1,80}$'),
  occurred_at timestamptz not null default now()
);

create index if not exists idx_notification_message_events_owner_time
  on public.notification_message_events (owner_user_id, occurred_at desc);
alter table public.notification_message_events enable row level security;
revoke all privileges on table public.notification_message_events from public, anon, authenticated, service_role;

create or replace function public.record_notification_message_event(
  p_owner_user_id uuid,
  p_member_id uuid,
  p_channel text,
  p_outcome text,
  p_provider_request_id text default null,
  p_error_code text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_id uuid;
begin
  if p_owner_user_id is null or p_member_id is null or p_channel is null or p_outcome is null or
     p_channel not in ('sms', 'whatsapp') or p_outcome not in ('sent', 'failed', 'unknown') then
    raise exception 'INVALID_NOTIFICATION_MESSAGE_EVENT' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.members
    where id = p_member_id and owner_user_id = p_owner_user_id and status <> 'Deleted'
  ) then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0001';
  end if;

  insert into public.notification_message_events (
    owner_user_id, member_id, channel, outcome, provider_request_id, error_code
  ) values (
    p_owner_user_id,
    p_member_id,
    p_channel,
    p_outcome,
    left(p_provider_request_id, 200),
    case when p_error_code ~ '^[A-Z0-9_]{1,80}$' then p_error_code else null end
  ) returning id into event_id;
  return event_id;
end;
$$;

revoke all on function public.record_notification_message_event(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_notification_message_event(uuid, uuid, text, text, text, text)
  to service_role;

create or replace function public.expire_stale_notification_deliveries(p_today date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if p_today is null then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;

  update public.notification_deliveries
  set status = case when status = 'sending' then 'unknown' else 'failed' end,
      lease_token = null,
      lease_expires_at = null,
      last_error_code = case when status = 'sending' then 'DELIVERY_RESULT_UNKNOWN' else 'REMINDER_WINDOW_CLOSED' end,
      updated_at = now()
  where scheduled_for < p_today - 7
    and (
      status = 'pending'
      or (status = 'sending' and lease_expires_at <= now())
    );
  get diagnostics changed = row_count;
  return changed;
end;
$$;

revoke all on function public.expire_stale_notification_deliveries(date)
  from public, anon, authenticated;
grant execute on function public.expire_stale_notification_deliveries(date)
  to service_role;

create or replace function public.notification_delivery_summary_for_trainer(p_owner_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
  month_start timestamptz := date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
  reminders_sent_today integer;
  manual_sent_today integer;
  reminders_sent_month integer;
  manual_sent_month integer;
  sms_sent_month integer;
  whatsapp_sent_month integer;
  pending_count integer;
  failed_count integer;
  unknown_count integer;
  message_failed_count integer;
  message_unknown_count integer;
  last_sent_at timestamptz;
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;

  select
    count(*) filter (where status = 'sent' and sent_at >= day_start),
    count(*) filter (where status = 'sent' and sent_at >= month_start),
    count(*) filter (where status = 'sent' and sent_at >= month_start and channel = 'sms'),
    count(*) filter (where status = 'sent' and sent_at >= month_start and channel = 'whatsapp'),
    count(*) filter (where status in ('pending', 'sending')),
    count(*) filter (where status = 'failed' and reviewed_at is null),
    count(*) filter (where status = 'unknown' and reviewed_at is null),
    max(sent_at) filter (where status = 'sent')
  into reminders_sent_today, reminders_sent_month, sms_sent_month, whatsapp_sent_month,
       pending_count, failed_count, unknown_count, last_sent_at
  from public.notification_deliveries
  where owner_user_id = p_owner_user_id;

  select
    count(*) filter (where outcome = 'sent' and occurred_at >= day_start),
    count(*) filter (where outcome = 'sent' and occurred_at >= month_start),
    count(*) filter (where outcome = 'sent' and occurred_at >= month_start and channel = 'sms') + sms_sent_month,
    count(*) filter (where outcome = 'sent' and occurred_at >= month_start and channel = 'whatsapp') + whatsapp_sent_month,
    count(*) filter (where outcome = 'failed' and occurred_at >= month_start),
    count(*) filter (where outcome = 'unknown' and occurred_at >= month_start),
    greatest(last_sent_at, max(occurred_at) filter (where outcome = 'sent'))
  into manual_sent_today, manual_sent_month, sms_sent_month, whatsapp_sent_month,
       message_failed_count, message_unknown_count, last_sent_at
  from public.notification_message_events
  where owner_user_id = p_owner_user_id;

  return jsonb_build_object(
    'sentToday', coalesce(reminders_sent_today, 0) + coalesce(manual_sent_today, 0),
    'sentThisMonth', coalesce(reminders_sent_month, 0) + coalesce(manual_sent_month, 0),
    'smsSentThisMonth', coalesce(sms_sent_month, 0),
    'whatsappSentThisMonth', coalesce(whatsapp_sent_month, 0),
    'remindersQueued', coalesce(pending_count, 0),
    'remindersFailed', coalesce(failed_count, 0),
    'remindersUnknown', coalesce(unknown_count, 0),
    'messagesFailedThisMonth', coalesce(message_failed_count, 0),
    'messagesUnknownThisMonth', coalesce(message_unknown_count, 0),
    'lastSentAt', last_sent_at,
    'asOf', now()
  );
end;
$$;

revoke all on function public.notification_delivery_summary_for_trainer(uuid)
  from public, anon, authenticated;
grant execute on function public.notification_delivery_summary_for_trainer(uuid)
  to service_role;

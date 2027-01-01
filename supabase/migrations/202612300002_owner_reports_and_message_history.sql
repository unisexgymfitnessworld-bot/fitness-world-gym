create table if not exists public.gym_owner_report_settings (
  workspace_owner_user_id uuid primary key references auth.users(id) on delete restrict,
  monthly_report_enabled boolean not null default false,
  email_enabled boolean not null default true,
  whatsapp_enabled boolean not null default true,
  whatsapp_recipient text,
  next_report_period_start date,
  updated_by_user_id uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  constraint gym_owner_report_settings_whatsapp_recipient_check
    check (whatsapp_recipient is null or whatsapp_recipient ~ '^\+[1-9][0-9]{7,14}$'),
  constraint gym_owner_report_settings_next_period_check
    check (next_report_period_start is null or extract(day from next_report_period_start) = 1)
);

alter table public.gym_owner_report_settings enable row level security;
revoke all privileges on table public.gym_owner_report_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.gym_owner_report_settings to service_role;
drop policy if exists "gym owner reports backend only" on public.gym_owner_report_settings;
create policy "gym owner reports backend only"
  on public.gym_owner_report_settings for all
  to service_role using (true) with check (true);

create table if not exists public.gym_owner_monthly_reports (
  id uuid primary key default extensions.gen_random_uuid(),
  workspace_owner_user_id uuid not null references auth.users(id) on delete restrict,
  period_start date not null,
  report_payload jsonb not null,
  created_at timestamptz not null default now(),
  unique (workspace_owner_user_id, period_start),
  constraint gym_owner_monthly_reports_first_day_check check (extract(day from period_start) = 1)
);

alter table public.gym_owner_monthly_reports enable row level security;
revoke all privileges on table public.gym_owner_monthly_reports from public, anon, authenticated, service_role;
grant select on table public.gym_owner_monthly_reports to service_role;

create table if not exists public.gym_owner_report_deliveries (
  id uuid primary key default extensions.gen_random_uuid(),
  report_id uuid not null references public.gym_owner_monthly_reports(id) on delete restrict,
  workspace_owner_user_id uuid not null references auth.users(id) on delete restrict,
  channel text not null check (channel in ('email', 'whatsapp')),
  recipient text not null check (length(trim(recipient)) between 3 and 254),
  segment_number integer not null check (segment_number > 0),
  content text not null check (length(content) between 1 and 100000),
  content_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'unknown')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  provider_request_id text check (provider_request_id is null or length(provider_request_id) <= 200),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[A-Z0-9_]{1,80}$'),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (report_id, channel, recipient, segment_number)
);

create index if not exists idx_gym_owner_report_deliveries_due
  on public.gym_owner_report_deliveries(next_attempt_at, created_at)
  where status in ('pending', 'failed', 'sending');
alter table public.gym_owner_report_deliveries enable row level security;
revoke all privileges on table public.gym_owner_report_deliveries from public, anon, authenticated, service_role;
grant select on table public.gym_owner_report_deliveries to service_role;

create or replace function public.create_owner_monthly_report_snapshot(
  p_workspace_owner_user_id uuid,
  p_period_start date
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  report_id uuid;
  payload jsonb;
begin
  if p_workspace_owner_user_id is null or p_period_start is null or extract(day from p_period_start) <> 1 then
    raise exception 'INVALID_OWNER_MONTHLY_REPORT' using errcode = 'P0001';
  end if;

  with current_members as (
    select
      member.id,
      member.reg_no,
      member.name,
      member.status,
      member.payment_status,
      member.plan_type,
      member.membership_due,
      member.fees_amount,
      coalesce(member.balance_amount, 0) as balance_amount,
      coalesce((
        select sum(receipt.amount)
        from public.payment_receipts receipt
        where receipt.member_id = member.id and receipt.owner_user_id = p_workspace_owner_user_id
      ), 0) as lifetime_collected
    from public.members member
    where member.owner_user_id = p_workspace_owner_user_id and member.status <> 'Deleted'
  ), month_receipts as (
    select receipt.receipt_no, receipt.paid_on, receipt.amount, receipt.method,
      member.reg_no, member.name
    from public.payment_receipts receipt
    join public.members member on member.id = receipt.member_id
    where receipt.owner_user_id = p_workspace_owner_user_id
      and receipt.paid_on >= p_period_start
      and receipt.paid_on < (p_period_start + interval '1 month')::date
      and member.status <> 'Deleted'
  )
  select jsonb_build_object(
    'periodStart', p_period_start,
    'periodEnd', (p_period_start + interval '1 month' - interval '1 day')::date,
    'generatedAt', now(),
    'activeMemberCount', (select count(*) from current_members where status = 'Active'),
    'paidMemberCount', (select count(*) from current_members where balance_amount <= 0),
    'openBalanceMemberCount', (select count(*) from current_members where balance_amount > 0),
    'openBalanceAmount', coalesce((select sum(balance_amount) from current_members where balance_amount > 0), 0),
    'periodCollectedAmount', coalesce((select sum(amount) from month_receipts), 0),
    'periodReceiptCount', (select count(*) from month_receipts),
    'paidMembers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'regNo', reg_no, 'name', name, 'status', status, 'planType', plan_type,
        'membershipDue', membership_due, 'feesAmount', fees_amount,
        'lifetimeCollected', lifetime_collected, 'balanceAmount', balance_amount
      ) order by name, reg_no)
      from current_members where balance_amount <= 0
    ), '[]'::jsonb),
    'openBalanceMembers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'regNo', reg_no, 'name', name, 'status', status, 'planType', plan_type,
        'membershipDue', membership_due, 'feesAmount', fees_amount,
        'lifetimeCollected', lifetime_collected, 'balanceAmount', balance_amount
      ) order by membership_due, name, reg_no)
      from current_members where balance_amount > 0
    ), '[]'::jsonb),
    'periodReceipts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'receiptNo', receipt_no, 'memberRegNo', reg_no, 'memberName', name,
        'paidOn', paid_on, 'amount', amount, 'method', method
      ) order by paid_on, receipt_no)
      from month_receipts
    ), '[]'::jsonb)
  ) into payload;

  insert into public.gym_owner_monthly_reports (workspace_owner_user_id, period_start, report_payload)
  values (p_workspace_owner_user_id, p_period_start, payload)
  on conflict (workspace_owner_user_id, period_start) do nothing
  returning id, report_payload into report_id, payload;

  if report_id is null then
    select report.id, report.report_payload into report_id, payload
    from public.gym_owner_monthly_reports report
    where report.workspace_owner_user_id = p_workspace_owner_user_id and report.period_start = p_period_start;
  end if;
  return jsonb_build_object('id', report_id, 'payload', payload);
end;
$$;

create or replace function public.enqueue_owner_report_delivery(
  p_report_id uuid,
  p_workspace_owner_user_id uuid,
  p_channel text,
  p_recipient text,
  p_segment_number integer,
  p_content text
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  delivery_id uuid;
  content_digest text;
begin
  if p_report_id is null or p_workspace_owner_user_id is null or
     p_channel not in ('email', 'whatsapp') or p_recipient is null or
     p_segment_number is null or p_segment_number < 1 or
     p_content is null or length(p_content) < 1 or length(p_content) > 100000 then
    raise exception 'INVALID_OWNER_REPORT_DELIVERY' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.gym_owner_monthly_reports report
    where report.id = p_report_id and report.workspace_owner_user_id = p_workspace_owner_user_id
  ) then
    raise exception 'OWNER_REPORT_NOT_FOUND' using errcode = 'P0001';
  end if;

  content_digest := encode(extensions.digest(p_content, 'sha256'), 'hex');
  insert into public.gym_owner_report_deliveries (
    report_id, workspace_owner_user_id, channel, recipient, segment_number, content, content_hash
  ) values (
    p_report_id, p_workspace_owner_user_id, p_channel, p_recipient, p_segment_number, p_content, content_digest
  ) on conflict (report_id, channel, recipient, segment_number) do nothing
  returning id into delivery_id;

  if delivery_id is null then
    select delivery.id into delivery_id
    from public.gym_owner_report_deliveries delivery
    where delivery.report_id = p_report_id and delivery.channel = p_channel
      and delivery.recipient = p_recipient and delivery.segment_number = p_segment_number;
    if exists (
      select 1 from public.gym_owner_report_deliveries delivery
      where delivery.id = delivery_id and delivery.content_hash <> content_digest
    ) then
      raise exception 'OWNER_REPORT_DELIVERY_CONTENT_CHANGED' using errcode = 'P0001';
    end if;
  end if;
  return delivery_id;
end;
$$;

create or replace function public.claim_due_owner_report_deliveries(
  p_limit integer default 20,
  p_channels text[] default null
)
returns table (
  delivery_id uuid,
  report_id uuid,
  workspace_owner_user_id uuid,
  channel text,
  recipient text,
  segment_number integer,
  content text,
  attempt_count integer,
  lease_token uuid
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 or
     (p_channels is not null and (cardinality(p_channels) = 0 or not (p_channels <@ array['email', 'whatsapp']::text[]))) then
    raise exception 'INVALID_OWNER_REPORT_CLAIM_LIMIT' using errcode = 'P0001';
  end if;
  return query
  with candidates as (
    select delivery.id
    from public.gym_owner_report_deliveries delivery
    where (p_channels is null or delivery.channel = any(p_channels))
      and (
        (delivery.status in ('pending', 'failed') and delivery.next_attempt_at <= now())
        or (delivery.status = 'sending' and delivery.lease_expires_at <= now())
      )
    order by delivery.next_attempt_at, delivery.created_at
    for update skip locked
    limit p_limit
  ), claimed as (
    update public.gym_owner_report_deliveries delivery
    set status = 'sending', attempt_count = delivery.attempt_count + 1,
        lease_token = extensions.gen_random_uuid(),
        lease_expires_at = now() + interval '2 minutes', updated_at = now()
    from candidates where delivery.id = candidates.id
    returning delivery.id, delivery.report_id, delivery.workspace_owner_user_id,
      delivery.channel, delivery.recipient, delivery.segment_number,
      delivery.content, delivery.attempt_count, delivery.lease_token
  )
  select claimed.id, claimed.report_id, claimed.workspace_owner_user_id,
    claimed.channel, claimed.recipient, claimed.segment_number,
    claimed.content, claimed.attempt_count, claimed.lease_token
  from claimed;
end;
$$;

create or replace function public.finish_owner_report_delivery(
  p_delivery_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_provider_request_id text default null,
  p_error_code text default null,
  p_retryable boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  current_attempt integer;
  next_status text;
begin
  if p_delivery_id is null or p_lease_token is null or p_outcome not in ('sent', 'failed', 'unknown') then
    raise exception 'INVALID_OWNER_REPORT_DELIVERY_OUTCOME' using errcode = 'P0001';
  end if;
  select attempt_count into current_attempt
  from public.gym_owner_report_deliveries
  where id = p_delivery_id and status = 'sending' and lease_token = p_lease_token
  for update;
  if current_attempt is null then return false; end if;

  next_status := case
    when p_outcome = 'sent' then 'sent'
    when p_outcome = 'unknown' then 'unknown'
    when p_retryable then 'pending'
    else 'failed'
  end;
  update public.gym_owner_report_deliveries
  set status = next_status,
      provider_request_id = left(p_provider_request_id, 200),
      last_error_code = case when p_error_code ~ '^[A-Z0-9_]{1,80}$' then p_error_code else null end,
      sent_at = case when next_status = 'sent' then now() else sent_at end,
      next_attempt_at = case when next_status = 'pending'
        then now() + make_interval(secs => least(21600, 60 * power(2, least(current_attempt - 1, 15)))::integer)
        else next_attempt_at end,
      lease_token = null, lease_expires_at = null, updated_at = now()
  where id = p_delivery_id and lease_token = p_lease_token;
  return true;
end;
$$;

create or replace function public.member_notification_history(
  p_workspace_owner_user_id uuid,
  p_member_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  history jsonb;
begin
  if p_workspace_owner_user_id is null or p_member_id is null then
    raise exception 'WORKSPACE_MEMBER_REQUIRED' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.members member
    where member.id = p_member_id and member.owner_user_id = p_workspace_owner_user_id
  ) then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(entry.payload order by entry.occurred_at desc), '[]'::jsonb)
  into history
  from (
    select event.occurred_at,
      jsonb_build_object(
        'id', event.id, 'source', 'manual', 'channel', event.channel,
        'outcome', event.outcome, 'occurredAt', event.occurred_at,
        'providerRequestId', event.provider_request_id, 'errorCode', event.error_code
      ) as payload
    from public.notification_message_events event
    where event.owner_user_id = p_workspace_owner_user_id and event.member_id = p_member_id
    union all
    select coalesce(delivery.sent_at, delivery.updated_at) as occurred_at,
      jsonb_build_object(
        'id', delivery.id, 'source', 'scheduled', 'channel', delivery.channel,
        'outcome', delivery.status, 'reminderType', delivery.reminder_type,
        'scheduledFor', delivery.scheduled_for,
        'occurredAt', coalesce(delivery.sent_at, delivery.updated_at),
        'providerRequestId', delivery.provider_request_id, 'errorCode', delivery.last_error_code,
        'reviewedAt', delivery.reviewed_at
      ) as payload
    from public.notification_deliveries delivery
    where delivery.owner_user_id = p_workspace_owner_user_id and delivery.member_id = p_member_id
  ) entry;
  return history;
end;
$$;

revoke all on function public.create_owner_monthly_report_snapshot(uuid, date) from public, anon, authenticated;
revoke all on function public.enqueue_owner_report_delivery(uuid, uuid, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.claim_due_owner_report_deliveries(integer, text[]) from public, anon, authenticated;
revoke all on function public.finish_owner_report_delivery(uuid, uuid, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.member_notification_history(uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_owner_monthly_report_snapshot(uuid, date) to service_role;
grant execute on function public.enqueue_owner_report_delivery(uuid, uuid, text, text, integer, text) to service_role;
grant execute on function public.claim_due_owner_report_deliveries(integer, text[]) to service_role;
grant execute on function public.finish_owner_report_delivery(uuid, uuid, text, text, text, boolean) to service_role;
grant execute on function public.member_notification_history(uuid, uuid) to service_role;

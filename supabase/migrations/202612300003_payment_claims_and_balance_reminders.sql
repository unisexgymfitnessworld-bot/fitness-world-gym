-- Incoming WhatsApp payment claims remain unverified until an owner approves
-- them. The unique provider ID makes webhook retries safe.
create table if not exists public.whatsapp_payment_claims (
  id uuid primary key default extensions.gen_random_uuid(),
  workspace_owner_user_id uuid not null references auth.users(id) on delete cascade,
  provider_message_id text not null check (length(provider_message_id) between 1 and 200),
  sender_phone text not null check (sender_phone ~ '^[0-9]{10,15}$'),
  member_id uuid references public.members(id) on delete set null,
  match_status text not null check (match_status in ('matched', 'unmatched', 'ambiguous')),
  message_excerpt text not null check (length(message_excerpt) between 1 and 800),
  received_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by_user_id uuid references auth.users(id),
  reviewed_at timestamptz,
  receipt_id uuid references public.payment_receipts(id) on delete set null,
  review_note text check (review_note is null or length(review_note) <= 180),
  created_at timestamptz not null default now(),
  unique (workspace_owner_user_id, provider_message_id)
);

create index if not exists idx_whatsapp_payment_claims_owner_queue
  on public.whatsapp_payment_claims(workspace_owner_user_id, received_at desc)
  where status = 'pending';
alter table public.whatsapp_payment_claims enable row level security;
revoke all privileges on public.whatsapp_payment_claims from public, anon, authenticated, service_role;

create or replace function public.receive_whatsapp_payment_claim(
  p_workspace_owner_user_id uuid,
  p_provider_message_id text,
  p_sender_phone text,
  p_message_excerpt text,
  p_received_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  sender_digits text := regexp_replace(coalesce(p_sender_phone, ''), '\D', '', 'g');
  safe_message text := left(btrim(coalesce(p_message_excerpt, '')), 800);
  matched_member_id uuid;
  candidate_count integer;
  claim_row public.whatsapp_payment_claims%rowtype;
begin
  if p_workspace_owner_user_id is null or p_provider_message_id is null
     or length(p_provider_message_id) not between 1 and 200
     or sender_digits !~ '^[0-9]{10,15}$'
     or safe_message = '' or p_received_at is null then
    raise exception 'INVALID_PAYMENT_CLAIM' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_workspace_owner_user_id::text || ':' || p_provider_message_id, 0));
  select * into claim_row
  from public.whatsapp_payment_claims
  where workspace_owner_user_id = p_workspace_owner_user_id
    and provider_message_id = p_provider_message_id;
  if found then
    return jsonb_build_object('claim', to_jsonb(claim_row), 'duplicate', true);
  end if;

  select count(*)::integer, (array_agg(candidate.id))[1]
  into candidate_count, matched_member_id
  from (
    select member.id
    from public.members as member
    where member.owner_user_id = p_workspace_owner_user_id
      and member.status <> 'Deleted'
      and length(regexp_replace(coalesce(member.phone, ''), '\D', '', 'g')) >= 10
      and right(regexp_replace(coalesce(member.phone, ''), '\D', '', 'g'), 10) = right(sender_digits, 10)
    limit 2
  ) as candidate;

  insert into public.whatsapp_payment_claims (
    workspace_owner_user_id, provider_message_id, sender_phone, member_id,
    match_status, message_excerpt, received_at
  ) values (
    p_workspace_owner_user_id, p_provider_message_id, sender_digits,
    case when candidate_count = 1 then matched_member_id else null end,
    case when candidate_count = 1 then 'matched' when candidate_count = 0 then 'unmatched' else 'ambiguous' end,
    safe_message, p_received_at
  ) returning * into claim_row;
  return jsonb_build_object('claim', to_jsonb(claim_row), 'duplicate', false);
end;
$$;

create or replace function public.list_whatsapp_payment_claims(p_workspace_owner_user_id uuid)
returns table (
  id uuid, provider_message_id text, sender_phone text, member_id uuid,
  match_status text, message_excerpt text, received_at timestamptz,
  status text, member_name text, member_reg_no text, member_balance numeric
)
language sql
security definer
set search_path = public
as $$
  select claim.id, claim.provider_message_id, claim.sender_phone, claim.member_id,
         claim.match_status, claim.message_excerpt, claim.received_at, claim.status,
         member.name, member.reg_no, member.balance_amount
  from public.whatsapp_payment_claims as claim
  left join public.members as member on member.id = claim.member_id
  where claim.workspace_owner_user_id = p_workspace_owner_user_id
    and claim.status = 'pending'
  order by claim.received_at desc
  limit 100;
$$;

create or replace function public.review_whatsapp_payment_claim(
  p_workspace_owner_user_id uuid,
  p_claim_id uuid,
  p_reviewer_user_id uuid,
  p_action text,
  p_member_id uuid default null,
  p_amount numeric default null,
  p_method text default null,
  p_paid_on date default null,
  p_receipt_no text default null,
  p_note text default null,
  p_today date default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  claim_row public.whatsapp_payment_claims%rowtype;
  payment_result jsonb;
  receipt_row public.payment_receipts%rowtype;
  selected_member_id uuid;
begin
  if p_workspace_owner_user_id is null or p_claim_id is null or p_reviewer_user_id is null
     or p_action is null or p_action not in ('approve', 'reject') or length(coalesce(p_note, '')) > 180 then
    raise exception 'INVALID_PAYMENT_CLAIM_REVIEW' using errcode = 'P0001';
  end if;
  select * into claim_row from public.whatsapp_payment_claims
    where id = p_claim_id and workspace_owner_user_id = p_workspace_owner_user_id for update;
  if not found then raise exception 'PAYMENT_CLAIM_NOT_FOUND' using errcode = 'P0002'; end if;
  if claim_row.status <> 'pending' then
    if claim_row.status = 'approved' and claim_row.receipt_id is not null then
      select * into receipt_row from public.payment_receipts where id = claim_row.receipt_id;
      return jsonb_build_object('claim', to_jsonb(claim_row), 'receipt', to_jsonb(receipt_row), 'duplicate', true);
    end if;
    raise exception 'PAYMENT_CLAIM_ALREADY_REVIEWED' using errcode = 'P0001';
  end if;

  if p_action = 'reject' then
    update public.whatsapp_payment_claims
    set status = 'rejected', reviewed_by_user_id = p_reviewer_user_id,
        reviewed_at = now(), review_note = nullif(btrim(p_note), '')
    where id = p_claim_id returning * into claim_row;
    return jsonb_build_object('claim', to_jsonb(claim_row), 'duplicate', false);
  end if;

  selected_member_id := coalesce(p_member_id, claim_row.member_id);
  if selected_member_id is null or p_amount is null or p_amount < 1 or p_amount > 1000000
     or round(p_amount, 2) <> p_amount
     or p_method is null or p_method not in ('Cash', 'UPI', 'Card', 'Bank Transfer', 'Other')
     or p_paid_on is null or p_today is null or p_receipt_no is null then
    raise exception 'INVALID_PAYMENT_CLAIM_APPROVAL' using errcode = 'P0001';
  end if;

  payment_result := public.collect_member_payment_atomic(
    selected_member_id, p_workspace_owner_user_id, p_paid_on, p_amount, p_method,
    left(concat('WhatsApp claim ', claim_row.id::text,
      case when nullif(btrim(p_note), '') is null then '' else ' · ' || btrim(p_note) end), 180),
    p_receipt_no, p_today, claim_row.id
  );
  select payment_result->'receipt' into payment_result;
  update public.whatsapp_payment_claims
  set member_id = selected_member_id, match_status = 'matched', status = 'approved',
      reviewed_by_user_id = p_reviewer_user_id, reviewed_at = now(), review_note = nullif(btrim(p_note), ''),
      receipt_id = (payment_result->>'id')::uuid
  where id = p_claim_id returning * into claim_row;
  return jsonb_build_object('claim', to_jsonb(claim_row), 'receipt', payment_result, 'duplicate', false);
end;
$$;

revoke all on function public.receive_whatsapp_payment_claim(uuid, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.receive_whatsapp_payment_claim(uuid, text, text, text, timestamptz) to service_role;
revoke all on function public.list_whatsapp_payment_claims(uuid) from public, anon, authenticated;
grant execute on function public.list_whatsapp_payment_claims(uuid) to service_role;
revoke all on function public.review_whatsapp_payment_claim(uuid, uuid, uuid, text, uuid, numeric, text, date, text, text, date) from public, anon, authenticated;
grant execute on function public.review_whatsapp_payment_claim(uuid, uuid, uuid, text, uuid, numeric, text, date, text, text, date) to service_role;

-- Serialize account provisioning across simultaneous developer-console requests.
create table if not exists public.trainer_account_provisioning_reservations (
  id uuid primary key,
  role text not null check (role in ('developer', 'trainer')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.trainer_account_provisioning_reservations enable row level security;
revoke all privileges on public.trainer_account_provisioning_reservations from public, anon, authenticated, service_role;

create or replace function public.reserve_trainer_account_slot(
  p_role text,
  p_known_account_ids uuid[],
  p_reservation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  account_limit integer;
  active_reservations integer;
  current_account_count integer;
begin
  if p_role is null or p_role not in ('developer', 'trainer') or p_reservation_id is null
     or coalesce(cardinality(p_known_account_ids), 0) > 1000 then
    raise exception 'INVALID_ACCOUNT_RESERVATION' using errcode = 'P0001';
  end if;
  account_limit := case when p_role = 'developer' then 1 else 2 end;
  perform pg_advisory_xact_lock(hashtextextended('gymos-account-provisioning:' || p_role, 0));
  delete from public.trainer_account_provisioning_reservations where expires_at <= now();
  select count(*)::integer into current_account_count
  from (
    select id from auth.users where raw_app_meta_data->>'role' = p_role
    union
    select id from auth.users
    where id = any(coalesce(p_known_account_ids, array[]::uuid[]))
      and raw_app_meta_data->>'role' is distinct from p_role
  ) as current_accounts;
  select count(*)::integer into active_reservations
  from public.trainer_account_provisioning_reservations
  where role = p_role and expires_at > now();
  if current_account_count + active_reservations >= account_limit then
    raise exception 'ACCOUNT_LIMIT_REACHED' using errcode = 'P0001';
  end if;
  insert into public.trainer_account_provisioning_reservations(id, role, expires_at)
  values (p_reservation_id, p_role, now() + interval '10 minutes');
  return true;
end;
$$;

create or replace function public.release_trainer_account_slot(p_reservation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare changed integer;
begin
  if p_reservation_id is null then return false; end if;
  delete from public.trainer_account_provisioning_reservations where id = p_reservation_id;
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

revoke all on function public.reserve_trainer_account_slot(text, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.reserve_trainer_account_slot(text, uuid[], uuid) to service_role;
revoke all on function public.release_trainer_account_slot(uuid) from public, anon, authenticated;
grant execute on function public.release_trainer_account_slot(uuid) to service_role;

-- Balance reminders start seven days after the membership end, then repeat
-- weekly. They are still opt-in, outbox-backed and idempotent per channel/date.
alter table public.notification_deliveries
  drop constraint if exists notification_deliveries_reminder_type_check;
alter table public.notification_deliveries
  add constraint notification_deliveries_reminder_type_check
  check (reminder_type in ('renewal_3day', 'renewal_due', 'balance_overdue'));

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
  if p_owner_user_id is null then raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001'; end if;
  if p_scheduled_for is null or p_scheduled_for > today_ist or p_reminder_type is null or p_channel is null or
     (p_reminder_type <> 'balance_overdue' and p_scheduled_for < today_ist - 7) or
     p_reminder_type not in ('renewal_3day', 'renewal_due', 'balance_overdue') or
     p_channel not in ('sms', 'whatsapp') then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;
  select * into member_row from public.members
    where id = p_member_id and owner_user_id = p_owner_user_id for update;
  if not found or member_row.status not in ('Active', 'Expired') then return; end if;
  if p_reminder_type = 'renewal_3day' and member_row.membership_due <> p_scheduled_for + 3 then return; end if;
  if p_reminder_type = 'renewal_due' and member_row.membership_due <> p_scheduled_for then return; end if;
  if p_reminder_type = 'balance_overdue' and
     (coalesce(member_row.balance_amount, 0) <= 0 or member_row.membership_due + 7 > p_scheduled_for or
      mod(p_scheduled_for - (member_row.membership_due + 7), 7) <> 0) then return; end if;
  if (p_channel = 'sms' and not member_row.sms_reminder_opt_in) or
     (p_channel = 'whatsapp' and not member_row.whatsapp_reminder_opt_in) then return; end if;

  insert into public.notification_deliveries(owner_user_id, member_id, reminder_type, channel, scheduled_for)
  values (p_owner_user_id, p_member_id, p_reminder_type, p_channel, p_scheduled_for)
  on conflict (owner_user_id, member_id, reminder_type, channel, scheduled_for) do nothing;

  update public.notification_deliveries as delivery
  set status = case when delivery.channel = 'whatsapp' then 'pending' else 'unknown' end,
      lease_token = null, lease_expires_at = null,
      last_error_code = case when delivery.channel = 'whatsapp' then 'DELIVERY_RETRY_AFTER_LEASE' else 'DELIVERY_RESULT_UNKNOWN' end,
      next_attempt_at = now(), updated_at = now()
  where delivery.owner_user_id = p_owner_user_id and delivery.member_id = p_member_id
    and delivery.reminder_type = p_reminder_type and delivery.channel = p_channel
    and delivery.scheduled_for = p_scheduled_for and delivery.status = 'sending'
    and delivery.lease_expires_at <= now();

  return query update public.notification_deliveries as delivery
  set status = 'sending', attempt_count = delivery.attempt_count + 1,
      lease_token = extensions.gen_random_uuid(), lease_expires_at = now() + interval '10 minutes',
      next_attempt_at = now(), last_error_code = null, updated_at = now()
  where delivery.owner_user_id = p_owner_user_id and delivery.member_id = p_member_id
    and delivery.reminder_type = p_reminder_type and delivery.channel = p_channel
    and delivery.scheduled_for = p_scheduled_for and delivery.status = 'pending'
    and delivery.next_attempt_at <= now()
  returning delivery.id, delivery.lease_token, delivery.attempt_count;
end;
$$;

revoke all on function public.claim_notification_delivery(uuid, uuid, text, text, date) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(uuid, uuid, text, text, date) to service_role;

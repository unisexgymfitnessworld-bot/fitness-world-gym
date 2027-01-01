-- Run after all migrations on a disposable Supabase/PostgreSQL database.
-- The transaction rolls back all account, member, claim, and receipt fixtures.
begin;

do $$
declare
  owner_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  second_owner_id uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  member_id uuid;
  duplicate_member_id uuid;
  claim_result jsonb;
  approved_result jsonb;
  repeated_result jsonb;
  balance_after numeric;
  first_reminder record;
  rejected boolean := false;
  today_date date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into auth.users(id, raw_app_meta_data)
  values (owner_id, '{"role":"trainer"}'::jsonb), (second_owner_id, '{"role":"trainer"}'::jsonb)
  on conflict (id) do nothing;

  insert into public.members (
    name, phone, age, gender, join_date, weight_kg, height_cm, goal,
    plan_type, membership_start, membership_due, fees_amount, payment_status,
    status, owner_user_id, sms_reminder_opt_in, whatsapp_reminder_opt_in,
    partial_paid_amount, balance_amount
  ) values (
    'WhatsApp Claim Member', '9000000001', 30, 'Other', today_date - 60, 80, 180, 'General Fitness',
    '1 Month', today_date - 45, today_date - 14, 1000, 'Pending',
    'Expired', owner_id, true, true, 0, 1000
  ) returning id into member_id;

  claim_result := public.receive_whatsapp_payment_claim(
    owner_id, '919000000001:MSG-1', '919000000001', 'I paid 400 by UPI', now()
  );
  if claim_result->>'duplicate' <> 'false' or claim_result->'claim'->>'match_status' <> 'matched'
     or (claim_result->'claim'->>'member_id')::uuid <> member_id then
    raise exception 'PAYMENT_CLAIM_PHONE_MATCH_FAILED';
  end if;
  select balance_amount into balance_after from public.members where id = member_id;
  if balance_after <> 1000 then raise exception 'PAYMENT_CLAIM_AUTO_MARKED_PAID'; end if;

  repeated_result := public.receive_whatsapp_payment_claim(
    owner_id, '919000000001:MSG-1', '919000000001', 'I paid 400 by UPI', now()
  );
  if repeated_result->>'duplicate' <> 'true' or repeated_result->'claim'->>'id' <> claim_result->'claim'->>'id' then
    raise exception 'PAYMENT_CLAIM_RETRY_WAS_NOT_DEDUPLICATED';
  end if;
  begin
    perform public.review_whatsapp_payment_claim(
      second_owner_id, (claim_result->'claim'->>'id')::uuid, second_owner_id,
      'approve', member_id, 400, 'UPI', today_date, 'FW-WA-CROSS-1', null, today_date
    );
  exception when others then rejected := true;
  end;
  if not rejected then raise exception 'CROSS_OWNER_PAYMENT_CLAIM_APPROVAL_SUCCEEDED'; end if;

  approved_result := public.review_whatsapp_payment_claim(
    owner_id, (claim_result->'claim'->>'id')::uuid, owner_id,
    'approve', member_id, 400, 'UPI', today_date, 'FW-WA-CLAIM-1', 'Verified bank entry', today_date
  );
  select balance_amount into balance_after from public.members where id = member_id;
  if balance_after is distinct from 600 or (approved_result->'receipt'->>'amount')::numeric is distinct from 400 then
    raise exception 'APPROVED_PAYMENT_RECEIPT_OR_BALANCE_INCORRECT';
  end if;
  repeated_result := public.review_whatsapp_payment_claim(
    owner_id, (claim_result->'claim'->>'id')::uuid, owner_id,
    'approve', member_id, 400, 'UPI', today_date, 'FW-WA-CLAIM-1', 'Verified bank entry', today_date
  );
  if repeated_result->>'duplicate' <> 'true' then raise exception 'PAYMENT_CLAIM_APPROVAL_NOT_IDEMPOTENT'; end if;

  insert into public.members (
    name, phone, age, gender, join_date, weight_kg, height_cm, goal,
    plan_type, membership_start, membership_due, fees_amount, payment_status,
    status, owner_user_id
  ) values (
    'Duplicate Phone Member', '9000000001', 32, 'Other', today_date, 82, 182, 'General Fitness',
    '1 Month', today_date, today_date + 30, 1000, 'Pending', 'Active', owner_id
  ) returning id into duplicate_member_id;
  claim_result := public.receive_whatsapp_payment_claim(
    owner_id, '919000000001:MSG-2', '919000000001', 'Payment sent', now()
  );
  if claim_result->'claim'->>'match_status' <> 'ambiguous' or claim_result->'claim'->>'member_id' is not null then
    raise exception 'AMBIGUOUS_PHONE_MATCH_WAS_ASSIGNED_AUTOMATICALLY';
  end if;

  select * into first_reminder from public.claim_notification_delivery(
    owner_id, member_id, 'balance_overdue', 'whatsapp', today_date
  );
  if first_reminder.delivery_id is null then raise exception 'WEEKLY_BALANCE_REMINDER_NOT_CLAIMED'; end if;
  select count(*) into balance_after from public.claim_notification_delivery(
    owner_id, member_id, 'balance_overdue', 'whatsapp', today_date
  );
  if balance_after <> 0 then raise exception 'WEEKLY_BALANCE_REMINDER_DUPLICATED'; end if;

  raise notice 'WhatsApp payment claim and balance reminder checks passed';
end $$;

rollback;

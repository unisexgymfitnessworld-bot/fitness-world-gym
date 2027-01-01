-- Uses synthetic data in a disposable database and rolls back all writes.
begin;

do $$
declare
  trainer uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  signup_key uuid := extensions.gen_random_uuid();
  renewal_key uuid := extensions.gen_random_uuid();
  member_id uuid;
  receipt_id uuid;
  original_lease uuid;
  claimed record;
  response jsonb;
  signup jsonb := '[{"name":"Workflow Recovery Member","phone":"9876543210","age":30,"gender":"Other",
    "join_date":"2026-12-01","weight_kg":80,"height_cm":180,"goal":"General Fitness",
    "training_type":"General","plan_type":"1 Month","membership_start":"2026-12-01",
    "membership_due":"2027-01-01","fees_amount":1000,"payment_status":"Partially Paid",
    "partial_paid_amount":100,"balance_amount":900,"status":"Active","initial_payment_method":"Cash",
    "sms_reminder_opt_in":true,"whatsapp_reminder_opt_in":true,"whatsapp_receipt_opt_in":true}]';
begin
  insert into auth.users(id) values (trainer);

  select id into strict member_id from public.create_members_idempotent(
    trainer, signup, '2026-12-01', array['FW-R-RECOVERY-1'], signup_key
  );
  if (select id from public.create_members_idempotent(
    trainer, signup, '2026-12-02', array['FW-R-RECOVERY-RETRY'], signup_key
  )) is distinct from member_id
    or (select count(*) from public.members where owner_user_id = trainer) <> 1
    or (select count(*) from public.payment_receipts where owner_user_id = trainer) <> 1 then
    raise exception 'SIGNUP_REPLAY_CHANGED_LEDGER';
  end if;
  begin
    perform * from public.create_members_idempotent(
      trainer, jsonb_set(signup, '{0,name}', '"Different member"'), '2026-12-01',
      array['FW-R-RECOVERY-CONFLICT'], signup_key
    );
    raise exception 'SIGNUP_KEY_CONFLICT_WAS_ACCEPTED';
  exception when others then
    if sqlerrm <> 'MEMBER_SIGNUP_REQUEST_REUSED' then raise; end if;
  end;

  select id into strict receipt_id from public.payment_receipts where owner_user_id = trainer;
  select * into strict claimed from public.claim_payment_receipt_deliveries(5);
  if claimed.delivery_id is distinct from receipt_id
    or claimed.recipient_phone is distinct from '9876543210'
    or exists (select from public.claim_payment_receipt_deliveries(5)) then
    raise exception 'RECEIPT_LEASE_DID_NOT_PREVENT_DUPLICATE_CLAIM';
  end if;
  original_lease := claimed.lease_token;
  if not public.finish_payment_receipt_delivery(
    receipt_id, original_lease, 'pending', null, 'WHATSAPP_GATEWAY_NOT_CONNECTED'
  ) or exists (select from public.claim_payment_receipt_deliveries(5)) then
    raise exception 'RECEIPT_RETRY_DID_NOT_BACK_OFF';
  end if;
  update public.payment_receipt_deliveries set next_attempt_at = now() where owner_user_id = trainer;
  select * into strict claimed from public.claim_payment_receipt_deliveries(5);
  if claimed.delivery_id is distinct from receipt_id or claimed.lease_token = original_lease
    or public.finish_payment_receipt_delivery(receipt_id, original_lease, 'sent', 'stale-attempt', null)
    or not public.finish_payment_receipt_delivery(receipt_id, claimed.lease_token, 'sent', 'confirmed-attempt', null) then
    raise exception 'RECEIPT_RETRY_DID_NOT_PRESERVE_KEY_AND_REPLACE_LEASE';
  end if;

  perform public.collect_member_payment_atomic(
    member_id, trainer, '2026-12-18', 250, 'UPI', 'Internal note', 'FW-R-RECOVERY-2',
    '2026-12-18', extensions.gen_random_uuid()
  );
  if (select balance_amount from public.members where id = member_id) is distinct from 650
    or not exists (select from public.payment_receipt_deliveries where owner_user_id = trainer
      and status = 'pending' and message_body like '%250%' and message_body not like '%Internal note%') then
    raise exception 'PARTIAL_PAYMENT_OR_RECEIPT_PRIVACY_FAILED';
  end if;
  update public.members set phone = '9876543211' where id = member_id;
  if exists (select from public.claim_payment_receipt_deliveries(5)) then
    raise exception 'OLD_PHONE_WAS_STILL_CLAIMABLE';
  end if;
  if not exists (select from public.payment_receipt_deliveries
      where owner_user_id = trainer and status = 'skipped' and last_error_code = 'RECEIPT_RECIPIENT_CHANGED')
    or exists (select from public.members where id = member_id
      and (sms_reminder_opt_in or whatsapp_reminder_opt_in or whatsapp_receipt_opt_in)) then
    raise exception 'OLD_PHONE_WAS_STILL_AUTHORIZED';
  end if;

  -- A payment to a shared number still records a receipt, with delivery suppressed.
  perform * from public.create_members_idempotent(
    trainer, jsonb_set(signup, '{0,phone}', '"9876543211"'), '2026-12-18',
    array['FW-R-RECOVERY-SHARED'], extensions.gen_random_uuid()
  );
  if not exists (select from public.payment_receipt_deliveries
    where owner_user_id = trainer and status = 'skipped' and last_error_code = 'RECEIPT_SHARED_PHONE') then
    raise exception 'SHARED_PHONE_WAS_NOT_SUPPRESSED';
  end if;

  perform public.collect_member_payment_atomic(
    member_id, trainer, '2026-12-21', 650, 'UPI', '', 'FW-R-RECOVERY-3',
    '2026-12-21', extensions.gen_random_uuid()
  );
  response := public.renew_member_atomic_idempotent(
    member_id, trainer, '2027-01-02', '2027-02-02', 1200, '1 Month', 'Pending',
    0, 1200, 'Scheduled', 'FW-R-RECOVERY-4', 'Cash', '2026-12-21', renewal_key
  );
  if (response->'member'->>'previous_access_until')::date is distinct from date '2027-01-01'
    or (response->'member'->>'balance_amount')::numeric is distinct from 1200 then
    raise exception 'EARLY_RENEWAL_LOST_OLD_ACCESS_OR_BALANCE';
  end if;
  perform * from public.create_attendance_atomic(member_id, trainer, '2026-12-21', null, '2026-12-21');
  perform * from public.create_attendance_atomic(member_id, trainer, '2027-01-01', null, '2027-01-01');
  perform * from public.create_attendance_atomic(member_id, trainer, '2027-01-02', null, '2027-01-02');
  begin
    perform * from public.create_attendance_atomic(member_id, trainer, '2027-02-02', null, '2027-02-02');
    raise exception 'UNPAID_EXPIRY_DAY_CHECK_IN_SUCCEEDED';
  exception when others then
    if sqlerrm <> 'MEMBERSHIP_INACTIVE' then raise; end if;
  end;
  begin
    perform public.renew_member_atomic_idempotent(
      member_id, trainer, '2027-01-02', '2027-02-02', 1200, '1 Month', 'Paid',
      1200, 0, 'Scheduled', 'FW-R-RECOVERY-DUPLICATE', 'Cash', '2026-12-21', extensions.gen_random_uuid()
    );
    raise exception 'DUPLICATE_RENEWAL_WAS_ACCEPTED';
  exception when others then
    if sqlerrm <> 'RENEWAL_ALREADY_SCHEDULED' then raise; end if;
  end;

  if has_table_privilege('authenticated', 'public.payment_receipt_deliveries', 'select')
    or has_function_privilege('anon', 'public.claim_payment_receipt_deliveries(integer)', 'execute')
    or has_function_privilege('authenticated', 'public.create_members_idempotent(uuid,jsonb,date,text[],uuid)', 'execute') then
    raise exception 'PRIVATE_SIGNUP_OR_RECEIPT_OPERATIONS_EXPOSED';
  end if;
end $$;

do $$
declare
  trainer uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  member_with_dues uuid;
  reminder_date date;
  today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  delivery record;
begin
  insert into auth.users(id) values (trainer);
  insert into public.members (
    name, phone, age, gender, join_date, weight_kg, height_cm, goal, plan_type,
    membership_start, membership_due, fees_amount, payment_status, status, owner_user_id,
    partial_paid_amount, opening_balance_amount, balance_amount, whatsapp_reminder_opt_in
  ) values (
    'Carried Balance Member', '9876543212', 30, 'Other', today_ist - 45, 80, 180, 'General Fitness', '1 Month',
    today_ist - 45, today_ist - 14, 1000, 'Partially Paid', 'Expired', trainer,
    500, 0, 500, true
  ) returning id into member_with_dues;
  perform public.renew_member_atomic_idempotent(
    member_with_dues, trainer, today_ist + 14, today_ist + 44, 800, '1 Month', 'Pending',
    0, 800, 'Scheduled', 'FW-R-CARRY-RENEWAL', 'Cash', today_ist - 13, extensions.gen_random_uuid()
  );
  if exists (select from public.list_overdue_balance_reminder_members(today_ist - 8) where id = member_with_dues) then
    raise exception 'CARRIED_BALANCE_REMINDER_SENT_BEFORE_GRACE_PERIOD';
  end if;
  select scheduled_for into strict reminder_date
  from public.list_overdue_balance_reminder_members(today_ist - 5) where id = member_with_dues;
  if reminder_date is distinct from today_ist - 7 then
    raise exception 'CARRIED_BALANCE_REMINDER_MISSED_FIRST_WEEK';
  end if;
  select scheduled_for into strict reminder_date
  from public.list_overdue_balance_reminder_members(today_ist) where id = member_with_dues;
  if reminder_date is distinct from today_ist then
    raise exception 'CARRIED_BALANCE_REMINDER_MISSED_WEEKLY_CATCH_UP';
  end if;
  if exists (select from public.claim_notification_delivery(trainer, member_with_dues, 'balance_overdue', 'sms', reminder_date)) then
    raise exception 'CARRIED_BALANCE_REMINDER_IGNORED_CHANNEL_CONSENT';
  end if;
  select * into strict delivery
  from public.claim_notification_delivery(trainer, member_with_dues, 'balance_overdue', 'whatsapp', reminder_date);
  if delivery.delivery_id is null then raise exception 'CARRIED_BALANCE_REMINDER_COULD_NOT_BE_CLAIMED'; end if;

  perform public.collect_member_payment_atomic(
    member_with_dues, trainer, today_ist, 500, 'UPI', '', 'FW-R-CARRY-SETTLED', today_ist, extensions.gen_random_uuid()
  );
  if exists (select from public.list_overdue_balance_reminder_members(today_ist) where id = member_with_dues)
    or exists (select from public.claim_notification_delivery(trainer, member_with_dues, 'balance_overdue', 'whatsapp', reminder_date))
    or (select balance_amount from public.members where id = member_with_dues) is distinct from 800 then
    raise exception 'SETTLED_CARRIED_BALANCE_OR_UNEXPIRED_CURRENT_FEES_WERE_STILL_REMINDABLE';
  end if;
  select scheduled_for into strict reminder_date
  from public.list_overdue_balance_reminder_members(today_ist + 51) where id = member_with_dues;
  if reminder_date is distinct from today_ist + 51 then
    raise exception 'CURRENT_BALANCE_REMINDER_MISSED_AFTER_CARRY_SETTLEMENT';
  end if;
  if has_function_privilege('authenticated', 'public.list_overdue_balance_reminder_members(date)', 'execute') then
    raise exception 'PRIVATE_BALANCE_REMINDER_LIST_EXPOSED';
  end if;
end $$;

rollback;

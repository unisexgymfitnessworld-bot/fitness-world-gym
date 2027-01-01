-- The production receipt policy is WhatsApp PDF only. All fixtures roll back.
begin;

do $$
declare
  gym_owner uuid := extensions.gen_random_uuid();
  opted_in uuid := extensions.gen_random_uuid();
  shared_member uuid := extensions.gen_random_uuid();
  opted_out uuid := extensions.gen_random_uuid();
  test_receipt_id uuid;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into auth.users(id, raw_app_meta_data) values (gym_owner, '{"role":"trainer"}');
  insert into public.members (id, owner_user_id, reg_no, name, phone, email, age, gender,
    join_date, weight_kg, height_cm, goal, status, payment_status, plan_type,
    training_type, membership_start, membership_due, fees_amount,
    partial_paid_amount, balance_amount, whatsapp_receipt_opt_in,
    email_receipt_opt_in, sms_receipt_opt_in)
  values (opted_in, gym_owner, 'FW-RECEIPT-ONLY-1', 'Receipt policy test', '9000000001', 'receipt@example.test',
    30, 'Other', today, 80, 180, 'General Fitness', 'Active', 'Pending',
    '1 Month', 'General', today, today + 30, 1000, 0, 1000, true, true, true);

  insert into public.payment_receipts (member_id, owner_user_id, receipt_no, paid_on,
    amount, method, note)
  values (opted_in, gym_owner, 'FW-R-POLICY-1', today, 100, 'UPI', 'Private note')
  returning id into test_receipt_id;

  if not exists (
    select from public.payment_receipt_deliveries
    where receipt_id = test_receipt_id and recipient_phone = '9000000001'
      and status = 'pending' and receipt_document->>'amount' = '100.00'
      and message_body not like '%Private note%'
  ) then raise exception 'WHATSAPP_PDF_RECEIPT_NOT_QUEUED'; end if;
  if exists (select from public.payment_receipt_channel_deliveries where member_id = opted_in) then
    raise exception 'LEGACY_EMAIL_OR_SMS_RECEIPT_QUEUED'; end if;

  insert into public.members (id, owner_user_id, reg_no, name, phone, age, gender,
    join_date, weight_kg, height_cm, goal, status, payment_status, plan_type,
    training_type, membership_start, membership_due, fees_amount,
    partial_paid_amount, balance_amount, whatsapp_receipt_opt_in)
  values (shared_member, gym_owner, 'FW-RECEIPT-ONLY-2', 'Shared contact test', '9000000001',
    31, 'Other', today, 80, 180, 'General Fitness', 'Active', 'Pending',
    '1 Month', 'General', today, today + 30, 1000, 0, 1000, true);
  insert into public.payment_receipts (member_id, owner_user_id, receipt_no, paid_on,
    amount, method)
  values (shared_member, gym_owner, 'FW-R-POLICY-2', today, 100, 'Cash')
  returning id into test_receipt_id;
  if not exists (
    select from public.payment_receipt_deliveries
    where receipt_id = test_receipt_id and status = 'skipped'
      and last_error_code = 'RECEIPT_SHARED_PHONE'
  ) then raise exception 'SHARED_PHONE_RECEIPT_NOT_SUPPRESSED'; end if;

  insert into public.members (id, owner_user_id, reg_no, name, phone, age, gender,
    join_date, weight_kg, height_cm, goal, status, payment_status, plan_type,
    training_type, membership_start, membership_due, fees_amount,
    partial_paid_amount, balance_amount, whatsapp_receipt_opt_in)
  values (opted_out, gym_owner, 'FW-RECEIPT-ONLY-3', 'No consent test', '9000000002',
    32, 'Other', today, 80, 180, 'General Fitness', 'Active', 'Pending',
    '1 Month', 'General', today, today + 30, 1000, 0, 1000, false);
  insert into public.payment_receipts (member_id, owner_user_id, receipt_no, paid_on,
    amount, method)
  values (opted_out, gym_owner, 'FW-R-POLICY-3', today, 100, 'Cash');
  if exists (select from public.payment_receipt_deliveries where member_id = opted_out)
    or exists (select from public.payment_receipt_channel_deliveries where member_id = opted_out) then
    raise exception 'OPTED_OUT_RECEIPT_QUEUED';
  end if;
end;
$$;

rollback;

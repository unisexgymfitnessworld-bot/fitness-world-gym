begin;

insert into auth.users(id) values ('6ac4767e-39b6-4c88-bd8e-9044a28ac736');
insert into public.members (
  id, owner_user_id, name, phone, email, age, gender, join_date,
  weight_kg, height_cm, goal, plan_type, membership_start, membership_due,
  fees_amount, whatsapp_receipt_opt_in, email_receipt_opt_in, sms_receipt_opt_in
) values (
  '82b9839a-6884-4234-b2b6-daf012be50ed', '6ac4767e-39b6-4c88-bd8e-9044a28ac736',
  'Receipt route test', '8940997955', 'receipt@example.test', 30, 'Other', '2026-12-31',
  70, 170, 'General Fitness', '1 Month', '2026-12-31', '2027-01-30',
  100, true, true, true
);
insert into public.payment_receipts (
  id, member_id, owner_user_id, receipt_no, paid_on, amount, method
) values (
  '2e0cde90-c586-4252-8a99-98119de1aed5', '82b9839a-6884-4234-b2b6-daf012be50ed',
  '6ac4767e-39b6-4c88-bd8e-9044a28ac736', 'FW-R-TEST-ONLY-WA', '2026-12-31', 100, 'Cash'
);

do $$
begin
  if (select count(*) from public.payment_receipt_deliveries
      where receipt_id = '2e0cde90-c586-4252-8a99-98119de1aed5' and status = 'pending') <> 1 then
    raise exception 'Expected one queued WhatsApp PDF receipt';
  end if;
  if (select count(*) from public.payment_receipt_channel_deliveries
      where receipt_id = '2e0cde90-c586-4252-8a99-98119de1aed5') <> 0 then
    raise exception 'Email or SMS receipt was queued';
  end if;
end;
$$;

rollback;

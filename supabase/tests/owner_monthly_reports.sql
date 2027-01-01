-- Run only against a disposable database after migrations through 202612300002.
-- The transaction rolls back all synthetic member/payment/report rows.
begin;

do $$
declare
  owner_id uuid := '55555555-5555-4555-8555-555555555555';
  member_id uuid := '66666666-6666-4666-8666-666666666666';
  manual_event_id uuid := '77777777-7777-4777-8777-777777777777';
  scheduled_event_id uuid := '88888888-8888-4888-8888-888888888888';
  first_snapshot jsonb;
  second_snapshot jsonb;
  report_id uuid;
  email_delivery_id uuid;
  whatsapp_delivery_id uuid;
  claimed record;
  history jsonb;
  delivery_status text;
begin
  insert into auth.users(id, raw_app_meta_data)
  values (owner_id, '{"role":"trainer"}'::jsonb)
  on conflict (id) do nothing;

  insert into public.members (
    id, owner_user_id, reg_no, name, phone, age, gender, join_date,
    weight_kg, height_cm, goal, status, payment_status, plan_type,
    membership_start, membership_due, fees_amount, partial_paid_amount, balance_amount
  ) values (
    member_id, owner_id, 'FW-REPORT-001', 'Monthly Report Test Member', '9000000021', 30, 'Other', '2026-10-01',
    80, 180, 'General Fitness', 'Active', 'Partially Paid', '1 Month',
    '2026-10-01', '2026-10-31', 1000, 750, 250
  );

  insert into public.payment_receipts (
    id, member_id, owner_user_id, receipt_no, paid_on, amount, method
  ) values (
    '99999999-9999-4999-8999-999999999999', member_id, owner_id, 'FW-REPORT-R1', '2026-10-15', 750, 'UPI'
  );

  first_snapshot := public.create_owner_monthly_report_snapshot(owner_id, '2026-10-01');
  second_snapshot := public.create_owner_monthly_report_snapshot(owner_id, '2026-10-01');
  if first_snapshot->>'id' is distinct from second_snapshot->>'id' then
    raise exception 'MONTHLY_REPORT_SNAPSHOT_NOT_IDEMPOTENT';
  end if;
  if (first_snapshot->'payload'->>'openBalanceAmount')::numeric <> 250 or
     (first_snapshot->'payload'->>'periodCollectedAmount')::numeric <> 750 or
     (first_snapshot->'payload'->>'periodReceiptCount')::integer <> 1 then
    raise exception 'MONTHLY_REPORT_LEDGER_TOTALS_INCORRECT';
  end if;
  report_id := (first_snapshot->>'id')::uuid;

  email_delivery_id := public.enqueue_owner_report_delivery(
    report_id, owner_id, 'email', 'owner@example.test', 1, 'Monthly test report'
  );
  if email_delivery_id is distinct from public.enqueue_owner_report_delivery(
    report_id, owner_id, 'email', 'owner@example.test', 1, 'Monthly test report'
  ) then
    raise exception 'MONTHLY_REPORT_DELIVERY_NOT_IDEMPOTENT';
  end if;
  whatsapp_delivery_id := public.enqueue_owner_report_delivery(
    report_id, owner_id, 'whatsapp', '+919876543210', 1, 'Monthly WhatsApp test report'
  );

  select * into claimed from public.claim_due_owner_report_deliveries(10, array['email']);
  if claimed.delivery_id is distinct from email_delivery_id or claimed.channel <> 'email' then
    raise exception 'REPORT_CHANNEL_CLAIM_FILTER_FAILED';
  end if;
  if not public.finish_owner_report_delivery(email_delivery_id, claimed.lease_token, 'sent', 'test-email', null, false) then
    raise exception 'REPORT_DELIVERY_FINISH_FAILED';
  end if;

  select * into claimed from public.claim_due_owner_report_deliveries(10, array['whatsapp']);
  if claimed.delivery_id is distinct from whatsapp_delivery_id or claimed.channel <> 'whatsapp' then
    raise exception 'WHATSAPP_REPORT_CHANNEL_CLAIM_FILTER_FAILED';
  end if;
  perform public.finish_owner_report_delivery(whatsapp_delivery_id, claimed.lease_token, 'failed', null, 'GATEWAY_OFFLINE', true);
  select status into delivery_status from public.gym_owner_report_deliveries where id = whatsapp_delivery_id;
  if delivery_status <> 'pending' then raise exception 'RETRYABLE_REPORT_DID_NOT_RETURN_TO_QUEUE'; end if;

  insert into public.notification_message_events (
    id, owner_user_id, member_id, occurred_at, channel, outcome
  ) values (manual_event_id, owner_id, member_id, now(), 'sms', 'sent');
  insert into public.notification_deliveries (
    id, owner_user_id, member_id, status, channel, reminder_type, scheduled_for, updated_at
  ) values (scheduled_event_id, owner_id, member_id, 'failed', 'whatsapp', 'renewal_due', '2026-10-31', now());
  history := public.member_notification_history(owner_id, member_id);
  if jsonb_array_length(history) <> 2 then raise exception 'MEMBER_MESSAGE_HISTORY_INCOMPLETE'; end if;

  if not has_table_privilege('service_role', 'public.gym_owner_monthly_reports', 'select') or
     not has_table_privilege('service_role', 'public.gym_owner_report_deliveries', 'select') then
    raise exception 'WORKER_REPORT_READ_PERMISSION_MISSING';
  end if;
end $$;

rollback;

-- Run only after all migrations on a disposable Supabase/PostgreSQL database.
-- Verifies consent gating, owner checks, competing claims, retry limits, and
-- ambiguous-result handling. The transaction always rolls back the fixtures.
begin;

do $$
declare
  trainer_a uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  trainer_b uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  opted_member uuid;
  opted_out_member uuid;
  today_date date := (now() at time zone 'Asia/Kolkata')::date;
  first_claim record;
  second_claim_count integer;
  retry_claim record;
  due_claim record;
  issue_count integer;
  consent_event_count integer;
  finished boolean;
begin
  insert into auth.users(id) values (trainer_a), (trainer_b);

  insert into public.members (
    name, phone, age, gender, join_date, weight_kg, height_cm, goal,
    plan_type, membership_start, membership_due, fees_amount, payment_status,
    status, owner_user_id, sms_reminder_opt_in, whatsapp_reminder_opt_in
  ) values (
    'Reminder Opted Member', '9000000001', 30, 'Other', today_date, 80, 180, 'General Fitness',
    '1 Month', today_date, today_date + 3, 1000, 'Pending', 'Active', trainer_a, true, true
  ) returning id into opted_member;

  insert into public.members (
    name, phone, age, gender, join_date, weight_kg, height_cm, goal,
    plan_type, membership_start, membership_due, fees_amount, payment_status,
    status, owner_user_id, sms_reminder_opt_in, whatsapp_reminder_opt_in
  ) values (
    'Reminder Opted Out Member', '9000000002', 30, 'Other', today_date, 80, 180, 'General Fitness',
    '1 Month', today_date, today_date + 3, 1000, 'Pending', 'Active', trainer_a, false, false
  ) returning id into opted_out_member;

  select count(*) into consent_event_count
  from public.notification_consent_events
  where owner_user_id = trainer_a and member_id = opted_member;
  if consent_event_count <> 2 then raise exception 'INITIAL_CONSENT_GRANTS_WERE_NOT_AUDITED'; end if;

  update public.members set sms_reminder_opt_in = true
  where id = opted_out_member and owner_user_id = trainer_a;
  update public.members set sms_reminder_opt_in = false
  where id = opted_out_member and owner_user_id = trainer_a;
  select count(*) into consent_event_count
  from public.notification_consent_events
  where owner_user_id = trainer_a and member_id = opted_out_member and channel = 'sms';
  if consent_event_count <> 2 then raise exception 'CONSENT_CHANGES_WERE_NOT_AUDITED'; end if;
  if has_table_privilege('service_role', 'public.notification_deliveries', 'select') then
    raise exception 'SERVICE_ROLE_CAN_BYPASS_DELIVERY_RPC';
  end if;
  if not has_function_privilege('service_role', 'public.review_notification_delivery_issue(uuid, uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.review_notification_delivery_issue(uuid, uuid)', 'execute') then
    raise exception 'DELIVERY_REVIEW_RPC_GRANTS_ARE_INVALID';
  end if;

  select * into first_claim from public.claim_notification_delivery(
    trainer_a, opted_member, 'renewal_3day', 'sms', today_date
  );
  if first_claim.delivery_id is null then
    raise exception 'OPTED_IN_MEMBER_WAS_NOT_CLAIMED';
  end if;

  select count(*) into second_claim_count from public.claim_notification_delivery(
    trainer_a, opted_member, 'renewal_3day', 'sms', today_date
  );
  if second_claim_count <> 0 then
    raise exception 'COMPETING_CLAIM_WAS_NOT_DEDUPLICATED';
  end if;

  select count(*) into second_claim_count from public.claim_notification_delivery(
    trainer_b, opted_member, 'renewal_3day', 'sms', today_date
  );
  if second_claim_count <> 0 then
    raise exception 'CROSS_OWNER_CLAIM_SUCCEEDED';
  end if;

  select count(*) into second_claim_count from public.claim_notification_delivery(
    trainer_a, opted_out_member, 'renewal_3day', 'sms', today_date
  );
  if second_claim_count <> 0 then
    raise exception 'OPTED_OUT_MEMBER_WAS_CLAIMED';
  end if;

  finished := public.finish_notification_delivery(
    first_claim.delivery_id, first_claim.lease_token, false, null, 'TEMPORARY_PROVIDER_FAILURE', false, true
  );
  if not finished then raise exception 'RETRYABLE_SEND_RESULT_NOT_RECORDED'; end if;

  select count(*) into issue_count from public.notification_deliveries
  where id = first_claim.delivery_id and status = 'pending' and next_attempt_at > now();
  if issue_count <> 1 then raise exception 'RETRYABLE_DELIVERY_DID_NOT_BACK_OFF'; end if;
  select count(*) into second_claim_count from public.claim_notification_delivery(
    trainer_a, opted_member, 'renewal_3day', 'sms', today_date
  );
  if second_claim_count <> 0 then raise exception 'DELIVERY_RETRIED_BEFORE_BACKOFF'; end if;

  update public.notification_deliveries
  set next_attempt_at = now() - interval '1 second'
  where id = first_claim.delivery_id;
  select * into retry_claim from public.claim_notification_delivery(
    trainer_a, opted_member, 'renewal_3day', 'sms', today_date
  );
  if retry_claim.delivery_id is distinct from first_claim.delivery_id or retry_claim.attempt_count is distinct from 2 then
    raise exception 'RETRY_DID_NOT_REUSE_DELIVERY';
  end if;

  finished := public.finish_notification_delivery(
    retry_claim.delivery_id, retry_claim.lease_token, false, null, 'PROVIDER_TIMEOUT', true
  );
  if not finished then raise exception 'AMBIGUOUS_RESULT_NOT_RECORDED'; end if;
  select count(*) into issue_count from public.list_notification_delivery_issues(trainer_a)
  where delivery_id = first_claim.delivery_id and status = 'unknown';
  if issue_count <> 1 then raise exception 'TRAINER_ISSUE_LIST_MISSED_UNKNOWN_DELIVERY'; end if;
  select count(*) into issue_count from public.list_notification_delivery_issues(trainer_b);
  if issue_count <> 0 then raise exception 'DELIVERY_ISSUE_LIST_CROSSED_WORKSPACE'; end if;
  finished := public.review_notification_delivery_issue(trainer_b, first_claim.delivery_id);
  if finished then raise exception 'CROSS_OWNER_DELIVERY_REVIEW_SUCCEEDED'; end if;
  finished := public.review_notification_delivery_issue(trainer_a, first_claim.delivery_id);
  if not finished then raise exception 'DELIVERY_ISSUE_COULD_NOT_BE_REVIEWED'; end if;
  select count(*) into issue_count from public.list_notification_delivery_issues(trainer_a)
  where delivery_id = first_claim.delivery_id;
  if issue_count <> 0 then raise exception 'REVIEWED_DELIVERY_REMAINS_IN_ISSUE_LIST'; end if;
  select count(*) into second_claim_count from public.claim_notification_delivery(
    trainer_a, opted_member, 'renewal_3day', 'sms', today_date
  );
  if second_claim_count <> 0 then raise exception 'AMBIGUOUS_DELIVERY_WAS_RESENT'; end if;

  update public.members
  set status = 'Expired', membership_due = today_date
  where id = opted_member and owner_user_id = trainer_a;
  select * into due_claim from public.claim_notification_delivery(
    trainer_a, opted_member, 'renewal_due', 'whatsapp', today_date
  );
  if due_claim.delivery_id is null then
    raise exception 'EXPIRED_DUE_DAY_MEMBER_WAS_NOT_CLAIMED';
  end if;
  finished := public.finish_notification_delivery(
    due_claim.delivery_id, due_claim.lease_token, false, null, 'PROVIDER_REJECTED', false
  );
  if not finished then raise exception 'FAILED_SEND_RESULT_NOT_RECORDED'; end if;
  select count(*) into issue_count from public.list_notification_delivery_issues(trainer_a)
  where delivery_id = due_claim.delivery_id and status = 'failed';
  if issue_count <> 1 then raise exception 'TRAINER_ISSUE_LIST_MISSED_FAILED_DELIVERY'; end if;

  raise notice 'notification delivery checks passed';
end $$;

rollback;

-- Run only against a disposable database after all migrations are applied.
-- The outer transaction always rolls back these synthetic trainer/member fixtures.
begin;

do $$
declare
  trainer_a uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  trainer_b uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  member_a uuid;
  result jsonb;
  receipt_count integer;
  attendance_count integer;
  member_balance numeric;
  summary jsonb;
begin
  insert into auth.users(id) values (trainer_a), (trainer_b);

  select id into strict member_a from public.create_members_atomic(
    trainer_a,
    '[{"name":"Tenant Boundary Test Member","phone":"9876543210","age":30,"gender":"Other",
       "join_date":"2026-12-01","weight_kg":80,"height_cm":180,"goal":"General Fitness",
       "training_type":"General","plan_type":"1 Month","membership_start":"2026-12-01",
       "membership_due":"2027-01-01","fees_amount":1000,"payment_status":"Partially Paid",
       "partial_paid_amount":100,"balance_amount":900,"status":"Active",
       "initial_payment_method":"Cash"}]'::jsonb,
    '2026-12-01', array['FW-R-20261201-TST0']
  );

  begin
    perform * from public.create_members_atomic(null, '[]'::jsonb, '2026-12-18', array[]::text[]);
    raise exception 'TEST_EXPECTED_OWNER_REJECTION_NOT_RAISED';
  exception when others then
    if sqlerrm <> 'WORKSPACE_OWNER_REQUIRED' then raise; end if;
  end;

  begin
    perform * from public.create_attendance_atomic(member_a, null, '2026-12-18', null, '2026-12-18');
    raise exception 'TEST_EXPECTED_OWNER_REJECTION_NOT_RAISED';
  exception when others then
    if sqlerrm <> 'WORKSPACE_OWNER_REQUIRED' then raise; end if;
  end;

  begin
    perform * from public.create_attendance_atomic(member_a, trainer_b, '2026-12-18', null, '2026-12-18');
    raise exception 'TEST_EXPECTED_MEMBER_ISOLATION_NOT_RAISED';
  exception when others then
    if sqlerrm <> 'MEMBER_NOT_FOUND' then raise; end if;
  end;

  begin
    perform public.collect_member_payment_atomic(
      member_a, trainer_b, '2026-12-18', 100, 'UPI', '', 'FW-R-20261218-TST1',
      '2026-12-18', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    );
    raise exception 'TEST_EXPECTED_MEMBER_ISOLATION_NOT_RAISED';
  exception when others then
    if sqlerrm <> 'MEMBER_NOT_FOUND' then raise; end if;
  end;

  begin
    perform public.renew_member_atomic_idempotent(
      member_a, trainer_b, '2026-12-18', '2027-01-18', 1000, '1 Month', 'Pending',
      0, 1000, 'Active', 'FW-R-20261218-TST2', 'Cash', '2026-12-18',
      'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    );
    raise exception 'TEST_EXPECTED_MEMBER_ISOLATION_NOT_RAISED';
  exception when others then
    if sqlerrm <> 'MEMBER_NOT_FOUND' then raise; end if;
  end;

  perform public.collect_member_payment_atomic(
    member_a, trainer_a, '2026-12-18', 250, 'UPI', 'test receipt', 'FW-R-20261218-TST3',
    '2026-12-18', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  );

  select count(*) into receipt_count from public.payment_receipts receipt where receipt.member_id = member_a;
  select count(*) into attendance_count from public.attendance attendance where attendance.member_id = member_a;
  select member.balance_amount into member_balance from public.members member where member.id = member_a;
  summary := public.payment_receipt_summary_for_trainer(
    trainer_b, null, null, '2026-12-01', '2027-01-01', null, null
  );

  if receipt_count <> 2 or attendance_count <> 0 or member_balance <> 650 then
    raise exception 'TENANT_ISOLATION_FAILED: receipts %, attendance %, balance %', receipt_count, attendance_count, member_balance;
  end if;
  if (summary->>'allTimeCollectedAmount')::numeric <> 0 then
    raise exception 'TENANT_SUMMARY_LEAKED_DATA';
  end if;

  insert into public.gym_closures (owner_user_id, closure_date, name)
    values (trainer_a, '2026-12-24', 'Test gym closure');
  begin
    perform * from public.create_attendance_atomic(member_a, trainer_a, '2026-12-20', null, '2026-12-24');
    raise exception 'SUNDAY_CHECK_IN_SUCCEEDED';
  exception when others then
    if sqlerrm not like 'GYM_CLOSED:%Sundays' then raise; end if;
  end;
  begin
    perform * from public.create_attendance_atomic(member_a, trainer_a, '2026-12-24', null, '2026-12-24');
    raise exception 'HOLIDAY_CHECK_IN_SUCCEEDED';
  exception when others then
    if sqlerrm not like 'GYM_CLOSED:%Test gym closure' then raise; end if;
  end;
  select count(*) into attendance_count
  from public.create_attendance_atomic(member_a, trainer_a, '2026-12-23', 80, '2026-12-24');
  if attendance_count <> 1 or not exists (
    select from public.members where id = member_a and membership_due = '2027-01-01'
  ) then
    raise exception 'ATTENDANCE_OR_CALENDAR_PLAN_DATES_INCORRECT';
  end if;

  result := public.renew_member_atomic_idempotent(
    member_a, trainer_a, '2027-01-02', '2027-03-02', 2400, '2 Months', 'Partially Paid',
    800, 1600, 'Scheduled', 'FW-R-20261224-TST4', 'Cash', '2026-12-24',
    'ffffffff-ffff-4fff-8fff-ffffffffffff'
  );
  if (result->'member'->>'opening_balance_amount')::numeric is distinct from 650
    or (result->'member'->>'balance_amount')::numeric is distinct from 2250
    or (result->'member'->>'membership_due')::date is distinct from date '2027-03-02'
    or (select count(*) from public.renewal_history where member_id = member_a) <> 1
    or (select count(*) from public.payment_receipts where member_id = member_a) <> 3 then
    raise exception 'RENEWAL_LEDGER_OR_PLAN_DATES_INCORRECT';
  end if;

  raise notice 'member creation, partial receipts, owner isolation, closures and renewal checks passed';
end $$;

rollback;

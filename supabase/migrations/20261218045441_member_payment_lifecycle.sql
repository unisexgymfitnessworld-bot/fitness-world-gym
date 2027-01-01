alter table public.members
  add column if not exists opening_balance_amount numeric(10, 2) not null default 0;

alter table public.members
  drop constraint if exists members_opening_balance_amount_check;

alter table public.members
  add constraint members_opening_balance_amount_check check (opening_balance_amount >= 0);

alter table public.members
  drop constraint if exists members_status_check;

alter table public.members
  add constraint members_status_check check (status in ('Scheduled', 'Active', 'Expired', 'Suspended', 'Deleted'));

alter table public.payment_receipts
  add column if not exists opening_balance_amount numeric(10, 2) not null default 0;

alter table public.payment_receipts
  drop constraint if exists payment_receipts_opening_balance_amount_check;

alter table public.payment_receipts
  add constraint payment_receipts_opening_balance_amount_check
    check (opening_balance_amount >= 0 and opening_balance_amount <= amount);

create or replace function public.create_members_atomic(
  p_owner_user_id uuid,
  p_members jsonb,
  p_paid_on date,
  p_receipt_nos text[]
)
returns setof public.members
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_input jsonb;
  member_row public.members%rowtype;
  receipt_no text;
  row_index integer := 0;
begin
  if jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) = 0 then
    raise exception 'MEMBER_INPUT_REQUIRED' using errcode = 'P0001';
  end if;

  for member_input in select value from jsonb_array_elements(p_members) as items(value)
  loop
    row_index := row_index + 1;
    insert into public.members (
      name, phone, age, gender, join_date, weight_kg, height_cm,
      goal, goal_other, health_problem, special_instruction,
      warmup_exercises, flexibility_training, cardio_training,
      plan_type, membership_start, membership_due, fees_amount,
      payment_status, status, avatar, training_type, address,
      partial_paid_amount, opening_balance_amount, balance_amount, owner_user_id
    ) values (
      member_input->>'name', member_input->>'phone', (member_input->>'age')::integer,
      member_input->>'gender', (member_input->>'join_date')::date,
      (member_input->>'weight_kg')::numeric, (member_input->>'height_cm')::numeric,
      member_input->>'goal', nullif(member_input->>'goal_other', ''),
      nullif(member_input->>'health_problem', ''), nullif(member_input->>'special_instruction', ''),
      nullif(member_input->>'warmup_exercises', ''), nullif(member_input->>'flexibility_training', ''),
      nullif(member_input->>'cardio_training', ''), member_input->>'plan_type',
      (member_input->>'membership_start')::date, (member_input->>'membership_due')::date,
      (member_input->>'fees_amount')::numeric, member_input->>'payment_status',
      member_input->>'status', nullif(member_input->>'avatar', ''),
      member_input->>'training_type', coalesce(member_input->>'address', ''),
      coalesce((member_input->>'partial_paid_amount')::numeric, 0), 0,
      coalesce((member_input->>'balance_amount')::numeric, 0), p_owner_user_id
    ) returning * into member_row;

    if member_row.partial_paid_amount > 0 then
      receipt_no := coalesce(
        p_receipt_nos[row_index],
        'FW-R-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS') || '-' || upper(substr(gen_random_uuid()::text, 1, 4))
      );
      insert into public.payment_receipts (
        member_id, owner_user_id, receipt_no, paid_on, amount, method, note
      ) values (
        member_row.id, p_owner_user_id, receipt_no, p_paid_on,
        member_row.partial_paid_amount,
        coalesce(nullif(member_input->>'initial_payment_method', ''), 'Cash'),
        'Initial membership payment'
      );
    end if;

    return next member_row;
  end loop;
  return;
end;
$$;

revoke all on function public.create_members_atomic(uuid, jsonb, date, text[])
  from public, anon, authenticated;
grant execute on function public.create_members_atomic(uuid, jsonb, date, text[])
  to service_role;

drop function if exists public.renew_member_atomic(uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, date);

create function public.renew_member_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_membership_start date,
  p_membership_due date,
  p_fees_amount numeric,
  p_plan_type text,
  p_payment_status text,
  p_partial_paid_amount numeric,
  p_balance_amount numeric,
  p_status text,
  p_receipt_no text,
  p_payment_method text,
  p_renewed_on date
)
returns setof public.members
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  old_member public.members%rowtype;
  prior_balance numeric;
begin
  select * into old_member
  from public.members
  where id = p_member_id
    and owner_user_id is not distinct from p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if old_member.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;
  if p_payment_method not in ('Cash', 'UPI', 'Card', 'Bank Transfer', 'Other') then
    raise exception 'INVALID_PAYMENT_METHOD' using errcode = 'P0001';
  end if;

  prior_balance := greatest(coalesce(old_member.balance_amount, 0), 0);

  insert into public.renewal_history (
    member_id, owner_user_id, old_plan_type, new_plan_type,
    old_start_date, old_due_date, new_start_date, new_due_date,
    amount, payment_status, renewed_on
  ) values (
    old_member.id, old_member.owner_user_id, old_member.plan_type, p_plan_type,
    old_member.membership_start, old_member.membership_due, p_membership_start, p_membership_due,
    p_fees_amount, p_payment_status, p_renewed_on
  );

  update public.members
  set membership_start = p_membership_start,
      membership_due = p_membership_due,
      fees_amount = p_fees_amount,
      plan_type = p_plan_type,
      payment_status = p_payment_status,
      partial_paid_amount = p_partial_paid_amount,
      opening_balance_amount = prior_balance,
      balance_amount = prior_balance + p_balance_amount,
      status = p_status,
      sms_sent_3days = false
  where id = p_member_id;

  if p_partial_paid_amount > 0 then
    insert into public.payment_receipts (
      member_id, owner_user_id, receipt_no, paid_on, amount, method, note
    ) values (
      old_member.id, old_member.owner_user_id, p_receipt_no, p_renewed_on,
      p_partial_paid_amount, p_payment_method,
      format('Membership Renewal: %s plan (%s to %s)', p_plan_type, p_membership_start, p_membership_due)
    );
  end if;

  return query select * from public.members where id = p_member_id;
end;
$$;

revoke all on function public.renew_member_atomic(uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, text, date)
  from public, anon, authenticated;
grant execute on function public.renew_member_atomic(uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, text, date)
  to service_role;

create or replace function public.collect_member_payment_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_paid_on date,
  p_amount numeric,
  p_method text,
  p_note text,
  p_receipt_no text,
  p_today date
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_row public.members%rowtype;
  receipt_row public.payment_receipts%rowtype;
  cycle_receipts numeric;
  legacy_collected numeric;
  current_collected numeric;
  opening_applied numeric;
  current_applied numeric;
  next_opening_balance numeric;
  next_current_balance numeric;
  next_balance numeric;
  next_payment_status text;
  next_member_status text;
begin
  select * into member_row
  from public.members
  where id = p_member_id
    and owner_user_id is not distinct from p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if member_row.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;
  if p_paid_on > p_today then
    raise exception 'PAYMENT_DATE_IN_FUTURE' using errcode = 'P0001';
  end if;

  select coalesce(sum(amount - opening_balance_amount), 0) into cycle_receipts
  from public.payment_receipts
  where member_id = p_member_id
    and (
      membership_start = member_row.membership_start
      or (membership_start is null and paid_on >= member_row.membership_start)
    );

  legacy_collected := greatest(least(member_row.partial_paid_amount - cycle_receipts, member_row.fees_amount), 0);
  current_collected := legacy_collected + cycle_receipts;
  next_current_balance := greatest(member_row.fees_amount - current_collected, 0);
  next_balance := greatest(coalesce(member_row.opening_balance_amount, 0), 0) + next_current_balance;
  if next_balance <= 0 then
    raise exception 'PAYMENT_ALREADY_SETTLED' using errcode = 'P0001';
  end if;
  if p_amount > next_balance then
    raise exception 'PAYMENT_EXCEEDS_BALANCE: ₹%', next_balance using errcode = 'P0001';
  end if;

  opening_applied := least(coalesce(member_row.opening_balance_amount, 0), p_amount);
  current_applied := p_amount - opening_applied;
  insert into public.payment_receipts (
    member_id, owner_user_id, receipt_no, paid_on, amount, opening_balance_amount, method, note
  ) values (
    p_member_id, p_owner_user_id, p_receipt_no, p_paid_on, p_amount,
    opening_applied, p_method,
    coalesce(p_note, '') || case when opening_applied > 0 then ' · Prior balance collected first' else '' end
  ) returning * into receipt_row;

  next_opening_balance := greatest(coalesce(member_row.opening_balance_amount, 0) - opening_applied, 0);
  current_collected := least(current_collected + current_applied, member_row.fees_amount);
  next_current_balance := greatest(member_row.fees_amount - current_collected, 0);
  next_balance := next_opening_balance + next_current_balance;
  next_payment_status := case
    when current_collected >= member_row.fees_amount then 'Paid'
    when current_collected > 0 then 'Partially Paid'
    else 'Pending'
  end;
  next_member_status := case
    when member_row.status in ('Deleted', 'Suspended') then member_row.status
    when member_row.membership_start > p_today then 'Scheduled'
    when member_row.membership_due < p_today then 'Expired'
    when member_row.membership_due = p_today and next_payment_status <> 'Paid' then 'Expired'
    else 'Active'
  end;

  update public.members
  set partial_paid_amount = current_collected,
      opening_balance_amount = next_opening_balance,
      balance_amount = next_balance,
      payment_status = next_payment_status,
      status = next_member_status
  where id = p_member_id
  returning * into member_row;

  return jsonb_build_object('member', to_jsonb(member_row), 'receipt', to_jsonb(receipt_row));
end;
$$;

revoke all on function public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date)
  from public, anon, authenticated;
grant execute on function public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date)
  to service_role;

create or replace function public.transfer_trainer_workspace_atomic(
  p_source_user_id uuid,
  p_target_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  moved_members integer;
  moved_receipts integer;
  moved_renewals integer;
begin
  if p_source_user_id = p_target_user_id then
    raise exception 'TRANSFER_TARGET_MUST_DIFFER' using errcode = 'P0001';
  end if;
  if not exists (select 1 from auth.users where id = p_source_user_id)
    or not exists (select 1 from auth.users where id = p_target_user_id) then
    raise exception 'TRANSFER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.members set owner_user_id = p_target_user_id where owner_user_id = p_source_user_id;
  get diagnostics moved_members = row_count;
  update public.payment_receipts set owner_user_id = p_target_user_id where owner_user_id = p_source_user_id;
  get diagnostics moved_receipts = row_count;
  update public.renewal_history set owner_user_id = p_target_user_id where owner_user_id = p_source_user_id;
  get diagnostics moved_renewals = row_count;

  return jsonb_build_object(
    'members', moved_members,
    'receipts', moved_receipts,
    'renewals', moved_renewals
  );
end;
$$;

revoke all on function public.transfer_trainer_workspace_atomic(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.transfer_trainer_workspace_atomic(uuid, uuid)
  to service_role;;

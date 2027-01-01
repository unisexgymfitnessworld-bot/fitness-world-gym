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
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;
  if p_members is null or jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members) = 0 then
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

create or replace function public.create_attendance_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_visit_date date,
  p_weight_kg numeric,
  p_today date
)
returns setof public.attendance
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_row public.members%rowtype;
  visit_in_membership boolean;
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;

  select * into member_row
  from public.members
  where id = p_member_id
    and owner_user_id = p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if member_row.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;

  if p_visit_date > p_today then
    raise exception 'VISIT_DATE_IN_FUTURE' using errcode = 'P0001';
  end if;

  visit_in_membership := p_visit_date between member_row.membership_start and member_row.membership_due;
  if not visit_in_membership then
    select exists (
      select 1
      from public.renewal_history
      where member_id = p_member_id
        and owner_user_id = p_owner_user_id
        and p_visit_date between old_start_date and old_due_date
    ) into visit_in_membership;
  end if;

  if not visit_in_membership then
    raise exception 'VISIT_OUTSIDE_MEMBERSHIP' using errcode = 'P0001';
  end if;

  if p_visit_date = p_today and member_row.status <> 'Active' then
    raise exception 'MEMBERSHIP_INACTIVE' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.attendance
    where member_id = p_member_id
      and visit_date = p_visit_date
  ) then
    raise exception 'VISIT_ALREADY_LOGGED' using errcode = 'P0001';
  end if;

  return query
  insert into public.attendance (member_id, visit_date, weight_kg)
  values (p_member_id, p_visit_date, p_weight_kg)
  returning *;
end;
$$;

revoke all on function public.create_attendance_atomic(uuid, uuid, date, numeric, date)
  from public, anon, authenticated;
grant execute on function public.create_attendance_atomic(uuid, uuid, date, numeric, date)
  to service_role;;

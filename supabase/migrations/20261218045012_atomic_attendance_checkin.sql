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
  -- Lock the member row so simultaneous check-ins for this member serialize.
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

  if p_visit_date > p_today then
    raise exception 'VISIT_DATE_IN_FUTURE' using errcode = 'P0001';
  end if;

  visit_in_membership := p_visit_date between member_row.membership_start and member_row.membership_due;
  if not visit_in_membership then
    select exists (
      select 1
      from public.renewal_history
      where member_id = p_member_id
        and owner_user_id is not distinct from p_owner_user_id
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

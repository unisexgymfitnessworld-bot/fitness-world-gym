create index if not exists idx_attendance_member_recent_visit
  on public.attendance (member_id, visit_date desc, created_at desc, id desc);

create or replace view public.member_latest_attendance
with (security_invoker = true)
as
select
  latest.id,
  latest.member_id,
  latest.visit_date,
  latest.weight_kg,
  latest.created_at,
  member.owner_user_id
from public.members as member
cross join lateral (
  select attendance.id, attendance.member_id, attendance.visit_date, attendance.weight_kg, attendance.created_at
  from public.attendance as attendance
  where attendance.member_id = member.id
  order by attendance.visit_date desc, attendance.created_at desc, attendance.id desc
  limit 1
) as latest;

revoke all on public.member_latest_attendance from anon, authenticated;
grant select on public.member_latest_attendance to service_role;;

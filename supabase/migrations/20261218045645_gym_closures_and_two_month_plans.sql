alter table public.members drop constraint if exists members_plan_type_check;
alter table public.members
  add constraint members_plan_type_check
  check (plan_type in ('1 Month', '2 Months', '3 Months', '6 Months', '1 Year', 'Custom'));

alter table public.renewal_history drop constraint if exists renewal_history_old_plan_type_check;
alter table public.renewal_history
  add constraint renewal_history_old_plan_type_check
  check (old_plan_type in ('1 Month', '2 Months', '3 Months', '6 Months', '1 Year', 'Custom'));

alter table public.renewal_history drop constraint if exists renewal_history_new_plan_type_check;
alter table public.renewal_history
  add constraint renewal_history_new_plan_type_check
  check (new_plan_type in ('1 Month', '2 Months', '3 Months', '6 Months', '1 Year', 'Custom'));

create table if not exists public.gym_closures (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  closure_date date not null,
  name text not null check (char_length(trim(name)) between 1 and 80),
  created_at timestamptz not null default now(),
  unique (owner_user_id, closure_date)
);

create index if not exists idx_gym_closures_owner_date
  on public.gym_closures(owner_user_id, closure_date);

alter table public.gym_closures enable row level security;
revoke all privileges on table public.gym_closures from anon, authenticated;
grant select, insert, update, delete on table public.gym_closures to service_role;

drop policy if exists "gym closures backend only" on public.gym_closures;
create policy "gym closures backend only"
on public.gym_closures for all
to anon, authenticated
using (false)
with check (false);

create or replace function public.prevent_attendance_on_gym_closure()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  gym_owner_id uuid;
  closure_name text;
begin
  select owner_user_id into gym_owner_id
  from public.members
  where id = new.member_id;

  if extract(isodow from new.visit_date) = 7 then
    raise exception 'GYM_CLOSED: The gym is closed on Sundays' using errcode = 'P0001';
  end if;

  select name into closure_name
  from public.gym_closures
  where owner_user_id = gym_owner_id
    and closure_date = new.visit_date;

  if found then
    raise exception 'GYM_CLOSED: The gym is closed for %', closure_name using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.prevent_attendance_on_gym_closure()
  from public, anon, authenticated;
grant execute on function public.prevent_attendance_on_gym_closure()
  to service_role;

drop trigger if exists prevent_attendance_on_gym_closure on public.attendance;
create trigger prevent_attendance_on_gym_closure
before insert on public.attendance
for each row execute function public.prevent_attendance_on_gym_closure();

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
  moved_closures integer;
  merged_closures integer;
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
  -- A target trainer may already have the same closed date. Preserve one
  -- closure for that date and count the source row as transferred too.
  delete from public.gym_closures source
  where source.owner_user_id = p_source_user_id
    and exists (
      select 1 from public.gym_closures target
      where target.owner_user_id = p_target_user_id
        and target.closure_date = source.closure_date
    );
  get diagnostics merged_closures = row_count;
  update public.gym_closures set owner_user_id = p_target_user_id where owner_user_id = p_source_user_id;
  get diagnostics moved_closures = row_count;
  moved_closures := moved_closures + merged_closures;

  return jsonb_build_object(
    'members', moved_members,
    'receipts', moved_receipts,
    'renewals', moved_renewals,
    'gymClosures', moved_closures
  );
end;
$$;

revoke all on function public.transfer_trainer_workspace_atomic(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.transfer_trainer_workspace_atomic(uuid, uuid)
  to service_role;;

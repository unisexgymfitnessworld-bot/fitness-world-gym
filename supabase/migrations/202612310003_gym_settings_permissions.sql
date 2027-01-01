-- Trainers may pause their workspace's reminders without editing provider secrets.
create table public.gym_reminder_preferences (
  workspace_owner_user_id uuid primary key references auth.users(id) on delete cascade,
  sms_paused boolean not null default false,
  whatsapp_paused boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.gym_reminder_preferences enable row level security;
revoke all on public.gym_reminder_preferences from public, anon, authenticated, service_role;
grant select on public.gym_reminder_preferences to service_role;

create function public.set_gym_reminder_pause(p_actor uuid, p_owner uuid, p_channel text, p_paused boolean)
returns public.gym_reminder_preferences
language plpgsql security definer set search_path = '' as $$
declare result public.gym_reminder_preferences;
begin
  if p_channel is null or p_channel not in ('sms','whatsapp') or p_paused is null then
    raise exception 'INVALID_GYM_REMINDER_SETTING';
  end if;
  if not exists (
    select from public.trainer_workspace_members t join auth.users u on u.id=t.user_id
    where t.user_id=p_actor and t.workspace_owner_user_id=p_owner and u.raw_app_meta_data->>'role'='trainer'
  ) then raise exception 'SHARED_TRAINER_ACCESS_REQUIRED'; end if;

  insert into public.gym_reminder_preferences (workspace_owner_user_id,sms_paused,whatsapp_paused,updated_by)
  values (p_owner,p_channel='sms' and p_paused,p_channel='whatsapp' and p_paused,p_actor)
  on conflict (workspace_owner_user_id) do update set
    sms_paused=case when p_channel='sms' then p_paused else gym_reminder_preferences.sms_paused end,
    whatsapp_paused=case when p_channel='whatsapp' then p_paused else gym_reminder_preferences.whatsapp_paused end,
    updated_by=p_actor,updated_at=now()
  returning * into result;
  return result;
end;
$$;

revoke all on function public.set_gym_reminder_pause(uuid,uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.set_gym_reminder_pause(uuid,uuid,text,boolean) to service_role;

-- Maintain the original duplicate-safe provisioning mechanism with one extra trainer seat.
create or replace function public.reserve_trainer_account_slot(p_role text, p_known_account_ids uuid[], p_reservation_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  account_limit int;
  active_reservations int;
  current_account_count int;
begin
  if p_role is null or p_role not in ('developer','trainer') or p_reservation_id is null
    or coalesce(cardinality(p_known_account_ids),0)>1000 then raise exception 'INVALID_ACCOUNT_RESERVATION'; end if;
  account_limit := case when p_role='developer' then 1 else 3 end;
  perform pg_advisory_xact_lock(hashtextextended('gymos-account-provisioning:'||p_role,0));
  delete from public.trainer_account_provisioning_reservations where expires_at<=now();
  select count(*)::int into current_account_count from (
    select id from auth.users where raw_app_meta_data->>'role'=p_role
    union select id from auth.users where id=any(coalesce(p_known_account_ids,array[]::uuid[]))
      and raw_app_meta_data->>'role' is distinct from p_role
  ) as accounts;
  select count(*)::int into active_reservations from public.trainer_account_provisioning_reservations
    where role=p_role and expires_at>now();
  if current_account_count+active_reservations>=account_limit then raise exception 'ACCOUNT_LIMIT_REACHED'; end if;
  insert into public.trainer_account_provisioning_reservations (id,role,expires_at)
    values(p_reservation_id,p_role,now()+interval '10 minutes');
  return true;
end;
$$;

-- Adding access to an established workspace must not move another workspace's records.
create function public.attach_trainer_to_gym(p_owner uuid, p_trainer uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  prior_owner uuid;
  seat_count int;
begin
  if p_owner is null or p_trainer is null or p_owner=p_trainer then raise exception 'DISTINCT_TRAINER_ACCOUNTS_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('gymos-workspace:'||p_owner::text,0));
  perform pg_advisory_xact_lock(hashtextextended('gymos-workspace-trainer:'||p_trainer::text,0));
  if not exists(select from public.trainer_workspace_members t join auth.users u on u.id=t.user_id
    where t.user_id=p_owner and t.workspace_owner_user_id=p_owner and u.raw_app_meta_data->>'role'='trainer')
    or not exists(select from auth.users where id=p_trainer and raw_app_meta_data->>'role'='trainer') then
    raise exception 'SHARED_TRAINER_ACCESS_REQUIRED';
  end if;
  select workspace_owner_user_id into prior_owner from public.trainer_workspace_members where user_id=p_trainer;
  select count(*)::int into seat_count from public.trainer_workspace_members where workspace_owner_user_id=p_owner;
  if prior_owner=p_owner then return jsonb_build_object('workspaceOwnerUserId',p_owner,'ownerAccounts',seat_count); end if;
  if prior_owner is not null or exists(select from public.trainer_workspace_members where workspace_owner_user_id=p_trainer)
    or exists(select from public.members where owner_user_id=p_trainer)
    or exists(select from public.payment_receipts where owner_user_id=p_trainer)
    or exists(select from public.renewal_history where owner_user_id=p_trainer)
    or exists(select from public.gym_closures where owner_user_id=p_trainer)
    or exists(select from public.gym_owner_report_settings where workspace_owner_user_id=p_trainer)
    or exists(select from public.whatsapp_payment_claims where workspace_owner_user_id=p_trainer) then
    raise exception 'TRAINER_OWNS_ANOTHER_WORKSPACE';
  end if;
  if seat_count>=3 then raise exception 'ACCOUNT_LIMIT_REACHED'; end if;
  insert into public.trainer_workspace_members(user_id,workspace_owner_user_id) values (p_trainer,p_owner);
  return jsonb_build_object('workspaceOwnerUserId',p_owner,'ownerAccounts',seat_count+1);
end;
$$;

revoke all on function public.attach_trainer_to_gym(uuid,uuid) from public, anon, authenticated;
grant execute on function public.attach_trainer_to_gym(uuid,uuid) to service_role;

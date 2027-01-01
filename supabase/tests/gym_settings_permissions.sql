begin;

do $$
declare
  primary_trainer uuid := 'b9e9eea4-528d-4107-b463-5f3e99be490a';
  second_trainer uuid := 'b9e9eea4-528d-4107-b463-5f3e99be490b';
  third_trainer uuid := 'b9e9eea4-528d-4107-b463-5f3e99be490c';
  outside_trainer uuid := 'b9e9eea4-528d-4107-b463-5f3e99be490d';
  developer uuid := 'b9e9eea4-528d-4107-b463-5f3e99be490e';
  row public.gym_reminder_preferences;
begin
  insert into auth.users(id,raw_app_meta_data) values
    (primary_trainer,'{"role":"trainer"}'),(second_trainer,'{"role":"trainer"}'),(developer,'{"role":"developer"}');
  insert into public.trainer_workspace_members(user_id,workspace_owner_user_id)
    values(primary_trainer,primary_trainer),(second_trainer,primary_trainer);
  insert into auth.users(id,raw_app_meta_data) values (third_trainer,'{"role":"trainer"}');
  if (public.attach_trainer_to_gym(primary_trainer,third_trainer)->>'ownerAccounts')::int <> 3
    or (public.attach_trainer_to_gym(primary_trainer,third_trainer)->>'ownerAccounts')::int <> 3 then
    raise exception 'THIRD_TRAINER_LINK_NOT_IDEMPOTENT';
  end if;
  begin
    perform public.reserve_trainer_account_slot('trainer',array[]::uuid[],extensions.gen_random_uuid());
    raise exception 'FOURTH_SEAT_WAS_ALLOWED';
  exception when others then if sqlerrm <> 'ACCOUNT_LIMIT_REACHED' then raise; end if;
  end;
  insert into auth.users(id,raw_app_meta_data) values (outside_trainer,'{"role":"trainer"}');
  begin
    perform public.attach_trainer_to_gym(primary_trainer,outside_trainer);
    raise exception 'EXTRA_TRAINER_WAS_LINKED';
  exception when others then if sqlerrm <> 'ACCOUNT_LIMIT_REACHED' then raise; end if;
  end;

  row := public.set_gym_reminder_pause(third_trainer,primary_trainer,'sms',true);
  if not row.sms_paused or row.whatsapp_paused or row.updated_by<>third_trainer then raise exception 'THIRD_TRAINER_CANNOT_PAUSE_SMS'; end if;
  row := public.set_gym_reminder_pause(second_trainer,primary_trainer,'whatsapp',true);
  if not row.sms_paused or not row.whatsapp_paused then raise exception 'WHATSAPP_PAUSE_OVERWROTE_SMS'; end if;
  row := public.set_gym_reminder_pause(primary_trainer,primary_trainer,'sms',false);
  if row.sms_paused or not row.whatsapp_paused then raise exception 'SMS_RESUME_OVERWROTE_WHATSAPP'; end if;
  begin
    perform public.set_gym_reminder_pause(outside_trainer,primary_trainer,'whatsapp',false);
    raise exception 'UNLINKED_TRAINER_CHANGED_SETTINGS';
  exception when others then if sqlerrm <> 'SHARED_TRAINER_ACCESS_REQUIRED' then raise; end if;
  end;
  begin
    perform public.set_gym_reminder_pause(developer,primary_trainer,'whatsapp',false);
    raise exception 'DEVELOPER_USED_TRAINER_SETTING';
  exception when others then if sqlerrm <> 'SHARED_TRAINER_ACCESS_REQUIRED' then raise; end if;
  end;
  if has_function_privilege('authenticated','public.set_gym_reminder_pause(uuid,uuid,text,boolean)','execute')
    or has_table_privilege('authenticated','public.gym_reminder_preferences','update') then
    raise exception 'REMINDER_SETTING_BYPASS_AVAILABLE';
  end if;
  raise notice 'Third seat, shared permission, workspace and channel isolation passed';
end;
$$;

rollback;

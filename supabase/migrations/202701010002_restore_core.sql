create or replace function public.reset_gym_data(p_owner uuid,p_digest text) returns void language plpgsql security definer set search_path='' as $$
begin
lock table public.renewal_history,public.trainer_whatsapp_followup_actions,public.trainer_whatsapp_followup_deliveries,public.gym_owner_report_deliveries,public.gym_owner_monthly_reports,public.whatsapp_payment_claims,public.payment_receipt_channel_deliveries,public.payment_receipt_deliveries,public.notification_message_events,public.notification_deliveries,public.notification_consent_events,public.member_signup_requests,public.payment_receipts,public.attendance,public.members,public.gym_closures in exclusive mode;
if encode(extensions.digest(public.export_gym_data(p_owner)::text,'sha256'),'hex') <> p_digest then raise exception 'DATA_CHANGED_EXPORT_AGAIN'; end if;
if exists(select from public.trainer_whatsapp_followup_deliveries where owner_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.gym_owner_report_deliveries where workspace_owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.payment_receipt_channel_deliveries where owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.payment_receipt_deliveries where owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.notification_deliveries where owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
delete from public.renewal_history where owner_user_id=p_owner;
delete from public.trainer_whatsapp_followup_actions where delivery_id in (select id from public.trainer_whatsapp_followup_deliveries where owner_id=p_owner);
delete from public.trainer_whatsapp_followup_deliveries where owner_id=p_owner;
delete from public.gym_owner_report_deliveries where workspace_owner_user_id=p_owner;
delete from public.gym_owner_monthly_reports where workspace_owner_user_id=p_owner;
delete from public.whatsapp_payment_claims where workspace_owner_user_id=p_owner;
delete from public.payment_receipt_channel_deliveries where owner_user_id=p_owner;
delete from public.payment_receipt_deliveries where owner_user_id=p_owner;
delete from public.notification_message_events where owner_user_id=p_owner;
delete from public.notification_deliveries where owner_user_id=p_owner;
delete from public.notification_consent_events where owner_user_id=p_owner;
delete from public.member_signup_requests where owner_user_id=p_owner;
delete from public.payment_receipts where owner_user_id=p_owner;
delete from public.attendance where member_id in (select id from public.members where owner_user_id=p_owner);
delete from public.members where owner_user_id=p_owner;
delete from public.gym_closures where owner_user_id=p_owner;
end; $$;

-- Restore core gym records only into an empty workspace. Delivery queues are never replayed.
create function public.restore_gym_core(p_owner uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare tab text; cols text; rowdata jsonb; n integer; result jsonb := '{}'::jsonb;
begin
  if p_owner is null or jsonb_typeof(p_data) <> 'object' then raise exception 'INVALID_BACKUP'; end if;
  lock table public.members,public.attendance,public.payment_receipts,public.renewal_history,public.gym_closures in exclusive mode;
  if exists(select from public.members where owner_user_id=p_owner)
     or exists(select from public.payment_receipts where owner_user_id=p_owner)
     or exists(select from public.renewal_history where owner_user_id=p_owner)
     or exists(select from public.gym_closures where owner_user_id=p_owner)
  then raise exception 'WORKSPACE_MUST_BE_EMPTY'; end if;
  foreach tab in array array['members','gym_closures','attendance','payment_receipts','renewal_history'] loop
    rowdata := coalesce(p_data->tab,'[]'::jsonb);
    if jsonb_typeof(rowdata) <> 'array' or jsonb_array_length(rowdata)>10000 then raise exception 'INVALID_BACKUP'; end if;
    if tab <> 'attendance' and exists(select from jsonb_array_elements(rowdata) r where (r->>'owner_user_id')::uuid is distinct from p_owner)
    then raise exception 'BACKUP_OWNER_MISMATCH'; end if;
    if tab='attendance' and exists(select from jsonb_array_elements(rowdata) r where not exists
      (select from public.members m where m.id=(r->>'member_id')::uuid and m.owner_user_id=p_owner))
    then raise exception 'INVALID_MEMBER_REFERENCE'; end if;
    if tab in ('payment_receipts','renewal_history') and exists(select from jsonb_array_elements(rowdata) r where not exists
      (select from public.members m where m.id=(r->>'member_id')::uuid and m.owner_user_id=p_owner))
    then raise exception 'INVALID_MEMBER_REFERENCE'; end if;
    select string_agg(format('%I',column_name),',' order by ordinal_position) into cols
      from information_schema.columns where table_schema='public' and table_name=tab
      and is_generated='NEVER' and is_identity='NO';
    execute format('insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I,$1)',tab,cols,cols,tab) using rowdata;
    get diagnostics n = row_count;
    result := result || jsonb_build_object(tab,n);
  end loop;
  return result;
end; $$;
revoke all on function public.restore_gym_core(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.restore_gym_core(uuid,jsonb) to service_role;

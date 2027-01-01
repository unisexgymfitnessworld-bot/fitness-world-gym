create function public.export_gym_data(p_owner uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb := '{}'::jsonb; rows jsonb;
begin
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.trainer_whatsapp_followup_actions t where delivery_id in (select id from public.trainer_whatsapp_followup_deliveries where owner_id=p_owner); result := result || jsonb_build_object('trainer_whatsapp_followup_actions',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.trainer_whatsapp_followup_deliveries t where owner_id=p_owner; result := result || jsonb_build_object('trainer_whatsapp_followup_deliveries',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.gym_owner_report_deliveries t where workspace_owner_user_id=p_owner; result := result || jsonb_build_object('gym_owner_report_deliveries',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.gym_owner_monthly_reports t where workspace_owner_user_id=p_owner; result := result || jsonb_build_object('gym_owner_monthly_reports',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.whatsapp_payment_claims t where workspace_owner_user_id=p_owner; result := result || jsonb_build_object('whatsapp_payment_claims',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.payment_receipt_channel_deliveries t where owner_user_id=p_owner; result := result || jsonb_build_object('payment_receipt_channel_deliveries',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.payment_receipt_deliveries t where owner_user_id=p_owner; result := result || jsonb_build_object('payment_receipt_deliveries',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.notification_message_events t where owner_user_id=p_owner; result := result || jsonb_build_object('notification_message_events',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.notification_deliveries t where owner_user_id=p_owner; result := result || jsonb_build_object('notification_deliveries',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.notification_consent_events t where owner_user_id=p_owner; result := result || jsonb_build_object('notification_consent_events',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.member_signup_requests t where owner_user_id=p_owner; result := result || jsonb_build_object('member_signup_requests',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.payment_receipts t where owner_user_id=p_owner; result := result || jsonb_build_object('payment_receipts',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.attendance t where member_id in (select id from public.members where owner_user_id=p_owner); result := result || jsonb_build_object('attendance',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.members t where owner_user_id=p_owner; result := result || jsonb_build_object('members',rows);
select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) into rows from public.gym_closures t where owner_user_id=p_owner; result := result || jsonb_build_object('gym_closures',rows);
return result; end; $$;
create function public.reset_gym_data(p_owner uuid,p_digest text) returns void language plpgsql security definer set search_path='' as $$
begin
lock table public.trainer_whatsapp_followup_actions,public.trainer_whatsapp_followup_deliveries,public.gym_owner_report_deliveries,public.gym_owner_monthly_reports,public.whatsapp_payment_claims,public.payment_receipt_channel_deliveries,public.payment_receipt_deliveries,public.notification_message_events,public.notification_deliveries,public.notification_consent_events,public.member_signup_requests,public.payment_receipts,public.attendance,public.members,public.gym_closures in exclusive mode;
if encode(extensions.digest(public.export_gym_data(p_owner)::text,'sha256'),'hex') <> p_digest then raise exception 'DATA_CHANGED_EXPORT_AGAIN'; end if;
if exists(select from public.trainer_whatsapp_followup_deliveries where owner_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.gym_owner_report_deliveries where workspace_owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.payment_receipt_channel_deliveries where owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.payment_receipt_deliveries where owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
if exists(select from public.notification_deliveries where owner_user_id=p_owner and status='sending') then raise exception 'DELIVERY_IN_PROGRESS_TRY_LATER'; end if;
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
revoke all on function public.export_gym_data(uuid),public.reset_gym_data(uuid,text) from public,anon,authenticated;
grant execute on function public.export_gym_data(uuid),public.reset_gym_data(uuid,text) to service_role;

create function public.prepare_gym_export(p_owner uuid) returns jsonb language sql security definer set search_path='' as $$
select jsonb_build_object('data',d,'digest',encode(extensions.digest(d::text,'sha256'),'hex')) from (select public.export_gym_data(p_owner) d) x;
$$;
revoke all on function public.prepare_gym_export(uuid) from public,anon,authenticated;
grant execute on function public.prepare_gym_export(uuid) to service_role;

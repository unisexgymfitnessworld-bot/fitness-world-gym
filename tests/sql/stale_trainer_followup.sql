-- Run against an isolated rehearsal database after the migrations. Transaction rolls back.
begin;
insert into auth.users (id,email,raw_app_meta_data)
values ('11111111-1111-4111-8111-111111111111','trainer-rehearsal@example.test','{"role":"trainer"}');
insert into public.trainer_workspace_members (user_id,workspace_owner_user_id)
values ('11111111-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111');
insert into public.trainer_whatsapp_followup_settings (trainer_id,phone,verified_at,daily_enabled)
values ('11111111-1111-4111-8111-111111111111','919000000001',now(),true);
insert into public.members (id,owner_user_id,name,phone,age,gender,join_date,weight_kg,height_cm,
  goal,plan_type,membership_start,membership_due,fees_amount,balance_amount,status)
values ('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111',
  'Synthetic member','9000000001',25,'Other',current_date,70,170,'General Fitness','1 Month',
  current_date,current_date+30,100,100,'Active');
insert into public.trainer_whatsapp_followup_deliveries
  (id,trainer_id,owner_id,phone,verified_at,requested_manually,day,segment,item_count,content)
select '33333333-3333-4333-8333-333333333333',trainer_id,trainer_id,phone,verified_at,false,
  (now() at time zone 'Asia/Kolkata')::date,1,1,'Synthetic due list'
from public.trainer_whatsapp_followup_settings;
insert into public.trainer_whatsapp_followup_actions (delivery_id,member_id,expected_balance,expected_due)
values ('33333333-3333-4333-8333-333333333333','22222222-2222-4222-8222-222222222222',
  100,current_date+30);
update public.members set status='Deleted' where id='22222222-2222-4222-8222-222222222222';
select * from public.claim_trainer_whatsapp_followup_deliveries();
do $$begin
  if (select status from public.trainer_whatsapp_followup_deliveries
      where id='33333333-3333-4333-8333-333333333333') <> 'skipped' then
    raise exception 'Deleted member remained in a trainer message';
  end if;
end$$;
rollback;

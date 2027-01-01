begin;

do $$
declare
  trainer uuid := 'c8b16f29-7bc9-4841-95e5-8c54e4d39600';
  second_trainer uuid := '9c38be35-4f53-4780-b30a-61446179be0d';
  member uuid := '4d72c8d2-4d5a-445b-afcb-afcc2efaa106';
  today date := (now() at time zone 'Asia/Kolkata')::date;
  delivery record;
  trainer_phone text := '919000000001';
  member_phone text := '9000000002';
  challenge text := '0011223344556677';
  reply_time timestamptz := now();
begin
  insert into auth.users(id,raw_app_meta_data) values(trainer,'{"role":"trainer"}');
  insert into public.trainer_workspace_members(user_id,workspace_owner_user_id) values(trainer,trainer);
  insert into auth.users(id,raw_app_meta_data) values(second_trainer,'{"role":"trainer"}');
  insert into public.trainer_workspace_members(user_id,workspace_owner_user_id) values(second_trainer,trainer);
  insert into public.members (id, owner_user_id, reg_no, name, phone, age, gender, join_date, weight_kg,
    height_cm, goal, status, payment_status, plan_type, training_type, membership_start, membership_due,
    fees_amount, partial_paid_amount, balance_amount, whatsapp_receipt_opt_in)
  values (member, trainer, 'FW-FOLLOWUP-1', 'Synthetic follow-up', member_phone, 30, 'Other', today,
    80, 180, 'General Fitness', 'Active', 'Pending', '1 Month', 'General', today-28, today+1, 1000, 0, 1000, true);
  insert into public.members (owner_user_id, reg_no, name, phone, age, gender, join_date, weight_kg,
    height_cm, goal, status, payment_status, plan_type, training_type, membership_start, membership_due,
    fees_amount, partial_paid_amount, balance_amount)
  values (trainer,'FW-FOLLOWUP-2','Later member','9000000003',30,'Other',today,80,180,'General Fitness',
    'Active','Pending','1 Month','General',today-27,today+3,1000,0,1000),
    (trainer,'FW-FOLLOWUP-3','Overdue member','9000000004',30,'Other',today,80,180,'General Fitness',
    'Expired','Pending','1 Month','General',today-31,today-1,1000,0,1000);

  perform public.configure_trainer_whatsapp_followups(trainer,'link',trainer_phone,challenge);
  if public.enqueue_trainer_whatsapp_followups(today,'https://gymos.example',trainer) <> 0 or
     public.apply_trainer_whatsapp_reply('91' || member_phone,'link',challenge,null,null,null,reply_time) <> 'ignored' or
     public.apply_trainer_whatsapp_reply(trainer_phone,'link',challenge,null,null,null,reply_time) <> 'linked' then
    raise exception 'TRAINER_PHONE_VERIFICATION_FAILED';
  end if;
  if not (select daily_enabled from public.trainer_whatsapp_followup_settings where trainer_id=trainer) then
    raise exception 'VERIFIED_DAILY_DEFAULT_NOT_ENABLED';
  end if;
  perform public.configure_trainer_whatsapp_followups(trainer,'daily',null,null,false);
  if public.enqueue_trainer_whatsapp_followups(today,'https://gymos.example') <> 0 or
     public.enqueue_trainer_whatsapp_followups(today,'https://gymos.example',trainer) <> 2 or
     public.enqueue_trainer_whatsapp_followups(today,'https://gymos.example',trainer) <> 0 then
    raise exception 'DIGEST_OPT_IN_OR_DEDUP_FAILED';
  end if;
  select * into strict delivery from public.claim_trainer_whatsapp_followup_deliveries();
  if delivery.phone <> trainer_phone or delivery.content not like ('%+91' || member_phone || '%')
     or delivery.content not like '%?paymentMember=%' or delivery.content like '%Later member%'
     or delivery.content like '%FW PAID%' or delivery.content like '%FW DUE%'
     or position('Overdue member' in delivery.content) = 0
     or position('Overdue member' in delivery.content) >= position('Synthetic follow-up' in delivery.content) then
    raise exception 'DIGEST_TARGET_WINDOW_OR_ORDER_INCORRECT';
  end if;
  if not public.finish_trainer_whatsapp_followup_delivery(delivery.id,delivery.lease_token,'sent') then
    raise exception 'DELIVERY_COULD_NOT_BE_COMPLETED';
  end if;
  perform public.configure_trainer_whatsapp_followups(second_trainer,'link','919000000005','ffeeddccbbaa9988');
  if public.apply_trainer_whatsapp_reply('919000000005','link','ffeeddccbbaa9988',null,null,null,reply_time) <> 'linked' or
     public.enqueue_trainer_whatsapp_followups(today,'https://gymos.example',second_trainer) <> 2 then
    raise exception 'SECOND_TRAINER_DIGEST_FAILED';
  end if;
  select * into strict delivery from public.claim_trainer_whatsapp_followup_deliveries();
  perform public.finish_trainer_whatsapp_followup_delivery(delivery.id,delivery.lease_token,'sent');
  if public.apply_trainer_whatsapp_reply('91' || member_phone,'paid','0011223344556677',100,'UPI','FW-R-FOLLOWUP-DENIED',reply_time) <> 'ignored' or
     public.apply_trainer_whatsapp_reply(trainer_phone,'due','0011223344556677',null,null,null,reply_time) <> 'ignored' or
     exists(select from public.payment_receipts where member_id=member) then
    raise exception 'MEMBER_OR_STILL_DUE_REPLY_CHANGED_LEDGER';
  end if;
  if public.apply_trainer_whatsapp_reply(trainer_phone,'paid','0011223344556677',250,'UPI','FW-R-FOLLOWUP-OK',reply_time) <> 'ignored'
     or public.apply_trainer_whatsapp_reply('919000000005','paid','ffeeddccbbaa9988',250,'UPI','FW-R-FOLLOWUP-STALE',reply_time) <> 'ignored' then
    raise exception 'TRAINER_CHAT_PAYMENT_COMMAND_WAS_NOT_DISABLED';
  end if;
  if (select balance_amount from public.members where id=member) <> 1000 or
     exists(select from public.payment_receipts where member_id=member) or
     exists(select from public.trainer_whatsapp_followup_actions where member_id=member) then
    raise exception 'TRAINER_DIGEST_CHANGED_PAYMENT_LEDGER';
  end if;
  if has_function_privilege('authenticated','public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz)','execute') then
    raise exception 'REPLY_RPC_PUBLICLY_ACCESSIBLE';
  end if;
  raise notice 'Trainer verification, due digest, and manual-only payment passed';
end;
$$;

rollback;

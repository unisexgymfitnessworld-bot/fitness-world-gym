create table public.gateway_whatsapp_alerts (
  id uuid primary key default extensions.gen_random_uuid(),
  incident_id uuid not null,
  recipient_phone text not null check (recipient_phone ~ '^91[6-9][0-9]{9}$'),
  incident_status text not null check (incident_status in ('disconnected','unavailable')),
  status text not null default 'pending' check (status in ('pending','sent')),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique(incident_id,recipient_phone)
);
alter table public.gateway_whatsapp_alerts enable row level security;
revoke all on public.gateway_whatsapp_alerts from public, anon, authenticated;
grant select, insert, update on public.gateway_whatsapp_alerts to service_role;

-- Trainers explicitly start this setup from their account; activate daily lists after proof from their phone.
create or replace function public.apply_trainer_whatsapp_reply(p_phone text, p_action text, p_code text,
  p_amount numeric, p_method text, p_receipt_no text, p_received_at timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
declare
  item record;
  current_member public.members%rowtype;
  result jsonb;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if p_received_at is null or p_received_at < now() - interval '1 day' or p_received_at > now() + interval '5 minutes' then
    return 'expired';
  end if;
  if p_action = 'link' then
    update public.trainer_whatsapp_followup_settings s set verified_at=now(), daily_enabled=true, challenge_hash=null, challenge_expires_at=null
    where s.phone=p_phone and s.challenge_expires_at > now() and s.challenge_hash=extensions.digest(lower(p_code),'sha256')
      and exists (select from public.trainer_workspace_members t join auth.users u on u.id=t.user_id
        where t.user_id=s.trainer_id and u.raw_app_meta_data->>'role'='trainer');
    return case when found then 'linked' else 'ignored' end;
  end if;

  select a.*, d.owner_id, d.day into item
  from public.trainer_whatsapp_followup_actions a join public.trainer_whatsapp_followup_deliveries d on d.id=a.delivery_id
  join public.trainer_whatsapp_followup_settings s on s.trainer_id=d.trainer_id
  join public.trainer_workspace_members t on t.user_id=d.trainer_id and t.workspace_owner_user_id=d.owner_id
  join auth.users u on u.id=t.user_id and u.raw_app_meta_data->>'role'='trainer'
  where a.code=lower(p_code) and d.phone=p_phone and s.phone=d.phone and s.verified_at=d.verified_at
    and d.status in ('sending','sent','unknown') and d.day=today and (p_received_at at time zone 'Asia/Kolkata')::date=d.day
    and p_received_at >= d.created_at - interval '5 seconds' for update of a,s;
  if not found then return 'ignored'; end if;
  if item.paid_recorded_at is not null then return 'already_recorded'; end if;
  select * into current_member from public.members m where m.id=item.member_id and m.owner_user_id=item.owner_id for update;
  if not found or current_member.status in ('Deleted','Suspended') or current_member.balance_amount <= 0
    or current_member.balance_amount is distinct from item.expected_balance
    or current_member.membership_due is distinct from item.expected_due then return 'stale'; end if;
  if p_action = 'due' then
    update public.trainer_whatsapp_followup_actions set checked_due_at=coalesce(checked_due_at,now()) where id=item.id;
    return 'still_due';
  end if;
  if p_action is distinct from 'paid' or p_amount is null or p_amount <= 0 or p_amount > current_member.balance_amount
    or round(p_amount,2) <> p_amount or p_method is null or p_method not in ('Cash','UPI','Card','Bank Transfer','Other') then
    return 'invalid_amount_or_method';
  end if;
  result := public.collect_member_payment_atomic(item.member_id,item.owner_id,today,p_amount,p_method,
    'Verified by trainer via WhatsApp',p_receipt_no,today,item.id);
  update public.trainer_whatsapp_followup_actions set receipt_id=(result->'receipt'->>'id')::uuid, paid_recorded_at=now()
    where id=item.id;
  return 'payment_recorded';
end;
$$;

revoke all on function public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz) to service_role;

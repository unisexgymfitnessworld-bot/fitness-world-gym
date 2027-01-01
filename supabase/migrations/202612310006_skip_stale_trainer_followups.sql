-- A queued trainer list must never mention a member deleted or renewed after it was built.
create or replace function public.claim_trainer_whatsapp_followup_deliveries()
returns table (id uuid, phone text, content text, lease_token uuid)
language plpgsql security definer set search_path = '' as $$
begin
  update public.trainer_whatsapp_followup_deliveries d
  set status = case when d.status='sending' then 'unknown' else 'skipped' end,
      lease_token = null, lease_expires_at = null
  where (d.status='pending' or (d.status='sending' and d.lease_expires_at <= now()))
    and (d.day < (now() at time zone 'Asia/Kolkata')::date or not exists (
      select from public.trainer_whatsapp_followup_settings s
      join public.trainer_workspace_members t on t.user_id=s.trainer_id
      join auth.users u on u.id=t.user_id
      where s.trainer_id=d.trainer_id and s.phone=d.phone and s.verified_at=d.verified_at
        and (d.requested_manually or s.daily_enabled) and t.workspace_owner_user_id=d.owner_id
        and u.raw_app_meta_data->>'role'='trainer')
      or exists (
        select from public.trainer_whatsapp_followup_actions a
        left join public.members m on m.id=a.member_id and m.owner_user_id=d.owner_id
        where a.delivery_id=d.id and (m.id is null or m.status='Deleted'
          or m.membership_due is distinct from a.expected_due
          or m.balance_amount is distinct from a.expected_balance)
      ));

  return query with eligible as (
    select d.id from public.trainer_whatsapp_followup_deliveries d
    where d.day=(now() at time zone 'Asia/Kolkata')::date and d.next_attempt_at <= now()
      and (d.status='pending' or (d.status='sending' and d.lease_expires_at <= now()))
    order by d.created_at,d.segment limit 5 for update skip locked
  ) update public.trainer_whatsapp_followup_deliveries d
    set status='sending', attempts=d.attempts+1,
      lease_token=extensions.gen_random_uuid(), lease_expires_at=now()+interval '10 minutes'
    from eligible where d.id=eligible.id
    returning d.id,d.phone,d.content,d.lease_token;
end;
$$;
revoke all on function public.claim_trainer_whatsapp_followup_deliveries() from public, anon, authenticated;
grant execute on function public.claim_trainer_whatsapp_followup_deliveries() to service_role;

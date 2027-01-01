-- The trainer digest is informational. A WhatsApp reply must never modify a
-- member's payment ledger; trainers record verified payments in GymOS.
create or replace function public.apply_trainer_whatsapp_reply(
  p_phone text, p_action text, p_code text, p_amount numeric,
  p_method text, p_receipt_no text, p_received_at timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p_action is distinct from 'link' then return 'ignored'; end if;
  if p_phone is null or p_phone !~ '^91[6-9][0-9]{9}$'
    or p_code is null or p_code !~ '^[a-f0-9]{16}$'
    or p_received_at is null
    or p_received_at < now() - interval '1 day'
    or p_received_at > now() + interval '5 minutes' then
    return 'ignored';
  end if;

  update public.trainer_whatsapp_followup_settings s
    set verified_at = now(), daily_enabled = true,
        challenge_hash = null, challenge_expires_at = null
    where s.phone = p_phone
      and s.challenge_expires_at > now()
      and s.challenge_hash = extensions.digest(p_code, 'sha256')
      and exists (
        select from public.trainer_workspace_members t
        join auth.users u on u.id = t.user_id
        where t.user_id = s.trainer_id
          and u.raw_app_meta_data->>'role' = 'trainer'
      );
  return case when found then 'linked' else 'ignored' end;
end;
$$;

revoke all on function public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz)
  from public, anon, authenticated;
grant execute on function public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz)
  to service_role;

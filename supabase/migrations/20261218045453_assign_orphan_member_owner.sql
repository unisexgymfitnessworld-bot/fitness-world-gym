create or replace function public.assign_orphan_member_owner_atomic(
  p_member_id uuid,
  p_target_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_row public.members%rowtype;
  moved_receipts integer;
  moved_renewals integer;
begin
  if not exists (select 1 from auth.users where id = p_target_user_id) then
    raise exception 'TRANSFER_ACCOUNT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select * into member_row
  from public.members
  where id = p_member_id and owner_user_id is null
  for update;

  if not found then
    raise exception 'ORPHAN_MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;

  update public.payment_receipts
  set owner_user_id = p_target_user_id
  where member_id = p_member_id;
  get diagnostics moved_receipts = row_count;

  update public.renewal_history
  set owner_user_id = p_target_user_id
  where member_id = p_member_id;
  get diagnostics moved_renewals = row_count;

  update public.members
  set owner_user_id = p_target_user_id
  where id = p_member_id and owner_user_id is null;

  if not found then
    raise exception 'ORPHAN_MEMBER_ALREADY_ASSIGNED' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'memberId', member_row.id,
    'regNo', member_row.reg_no,
    'receipts', moved_receipts,
    'renewals', moved_renewals
  );
end;
$$;

revoke all on function public.assign_orphan_member_owner_atomic(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.assign_orphan_member_owner_atomic(uuid, uuid)
  to service_role;;

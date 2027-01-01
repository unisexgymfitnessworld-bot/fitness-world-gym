alter table public.payment_receipts
  add column if not exists idempotency_key uuid;

create unique index if not exists idx_payment_receipts_owner_idempotency_key
  on public.payment_receipts(owner_user_id, idempotency_key)
  where idempotency_key is not null and owner_user_id is not null;

drop function if exists public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date, uuid);

create function public.collect_member_payment_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_paid_on date,
  p_amount numeric,
  p_method text,
  p_note text,
  p_receipt_no text,
  p_today date,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_row public.members%rowtype;
  receipt_row public.payment_receipts%rowtype;
  cycle_receipts numeric;
  legacy_collected numeric;
  current_collected numeric;
  opening_applied numeric;
  current_applied numeric;
  next_opening_balance numeric;
  next_current_balance numeric;
  next_balance numeric;
  next_payment_status text;
  next_member_status text;
begin
  if p_idempotency_key is null then
    raise exception 'PAYMENT_REQUEST_KEY_REQUIRED' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_user_id::text || ':' || p_idempotency_key::text, 0));

  select * into receipt_row
  from public.payment_receipts
  where owner_user_id = p_owner_user_id
    and idempotency_key = p_idempotency_key;

  if found then
    if receipt_row.member_id <> p_member_id then
      raise exception 'PAYMENT_REQUEST_KEY_REUSED' using errcode = 'P0001';
    end if;
    select * into member_row
    from public.members
    where id = p_member_id
      and owner_user_id is not distinct from p_owner_user_id
    for update;
    if not found then
      raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
    end if;
    return jsonb_build_object(
      'member', to_jsonb(member_row),
      'receipt', to_jsonb(receipt_row),
      'idempotentReplay', true
    );
  end if;

  select * into member_row
  from public.members
  where id = p_member_id
    and owner_user_id is not distinct from p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if member_row.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;
  if p_paid_on > p_today then
    raise exception 'PAYMENT_DATE_IN_FUTURE' using errcode = 'P0001';
  end if;

  select coalesce(sum(amount - opening_balance_amount), 0) into cycle_receipts
  from public.payment_receipts
  where member_id = p_member_id
    and (
      membership_start = member_row.membership_start
      or (membership_start is null and paid_on >= member_row.membership_start)
    );

  legacy_collected := greatest(least(member_row.partial_paid_amount - cycle_receipts, member_row.fees_amount), 0);
  current_collected := legacy_collected + cycle_receipts;
  next_current_balance := greatest(member_row.fees_amount - current_collected, 0);
  next_balance := greatest(coalesce(member_row.opening_balance_amount, 0), 0) + next_current_balance;
  if next_balance <= 0 then
    raise exception 'PAYMENT_ALREADY_SETTLED' using errcode = 'P0001';
  end if;
  if p_amount > next_balance then
    raise exception 'PAYMENT_EXCEEDS_BALANCE: ₹%', next_balance using errcode = 'P0001';
  end if;

  opening_applied := least(coalesce(member_row.opening_balance_amount, 0), p_amount);
  current_applied := p_amount - opening_applied;
  insert into public.payment_receipts (
    member_id, owner_user_id, receipt_no, paid_on, amount, opening_balance_amount,
    method, note, idempotency_key
  ) values (
    p_member_id, p_owner_user_id, p_receipt_no, p_paid_on, p_amount,
    opening_applied, p_method,
    coalesce(p_note, '') || case when opening_applied > 0 then ' · Prior balance collected first' else '' end,
    p_idempotency_key
  ) returning * into receipt_row;

  next_opening_balance := greatest(coalesce(member_row.opening_balance_amount, 0) - opening_applied, 0);
  current_collected := least(current_collected + current_applied, member_row.fees_amount);
  next_current_balance := greatest(member_row.fees_amount - current_collected, 0);
  next_balance := next_opening_balance + next_current_balance;
  next_payment_status := case
    when current_collected >= member_row.fees_amount then 'Paid'
    when current_collected > 0 then 'Partially Paid'
    else 'Pending'
  end;
  next_member_status := case
    when member_row.status in ('Deleted', 'Suspended') then member_row.status
    when member_row.membership_start > p_today then 'Scheduled'
    when member_row.membership_due < p_today then 'Expired'
    when member_row.membership_due = p_today and next_payment_status <> 'Paid' then 'Expired'
    else 'Active'
  end;

  update public.members
  set partial_paid_amount = current_collected,
      opening_balance_amount = next_opening_balance,
      balance_amount = next_balance,
      payment_status = next_payment_status,
      status = next_member_status
  where id = p_member_id
  returning * into member_row;

  return jsonb_build_object(
    'member', to_jsonb(member_row),
    'receipt', to_jsonb(receipt_row),
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date, uuid)
  from public, anon, authenticated;
grant execute on function public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date, uuid)
  to service_role;;

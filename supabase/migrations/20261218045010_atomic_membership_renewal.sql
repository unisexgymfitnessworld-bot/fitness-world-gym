create or replace function public.renew_member_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_membership_start date,
  p_membership_due date,
  p_fees_amount numeric,
  p_plan_type text,
  p_payment_status text,
  p_partial_paid_amount numeric,
  p_balance_amount numeric,
  p_status text,
  p_receipt_no text,
  p_renewed_on date
)
returns setof public.members
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  old_member public.members%rowtype;
begin
  select * into old_member
  from public.members
  where id = p_member_id
    and owner_user_id is not distinct from p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;

  if old_member.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;

  insert into public.renewal_history (
    member_id, owner_user_id, old_plan_type, new_plan_type,
    old_start_date, old_due_date, new_start_date, new_due_date,
    amount, payment_status, renewed_on
  ) values (
    old_member.id, old_member.owner_user_id, old_member.plan_type, p_plan_type,
    old_member.membership_start, old_member.membership_due, p_membership_start, p_membership_due,
    p_fees_amount, p_payment_status, p_renewed_on
  );

  update public.members
  set membership_start = p_membership_start,
      membership_due = p_membership_due,
      fees_amount = p_fees_amount,
      plan_type = p_plan_type,
      payment_status = p_payment_status,
      partial_paid_amount = p_partial_paid_amount,
      balance_amount = p_balance_amount,
      status = p_status,
      sms_sent_3days = false
  where id = p_member_id;

  if p_partial_paid_amount > 0 then
    insert into public.payment_receipts (
      member_id, owner_user_id, receipt_no, paid_on, amount, method, note
    ) values (
      old_member.id, old_member.owner_user_id, p_receipt_no, p_renewed_on,
      p_partial_paid_amount, 'Cash',
      format('Membership Renewal: %s plan (%s to %s)', p_plan_type, p_membership_start, p_membership_due)
    );
  end if;

  return query select * from public.members where id = p_member_id;
end;
$$;

revoke all on function public.renew_member_atomic(uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, date)
  from public, anon, authenticated;
grant execute on function public.renew_member_atomic(uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, date)
  to service_role;

create or replace function public.collect_member_payment_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_paid_on date,
  p_amount numeric,
  p_method text,
  p_note text,
  p_receipt_no text,
  p_today date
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
  collected_total numeric;
  next_balance numeric;
  next_payment_status text;
  next_member_status text;
begin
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
  if member_row.fees_amount <= 0 then
    raise exception 'PAYMENT_NOT_REQUIRED' using errcode = 'P0001';
  end if;
  if p_paid_on > p_today then
    raise exception 'PAYMENT_DATE_IN_FUTURE' using errcode = 'P0001';
  end if;

  select coalesce(sum(amount), 0) into cycle_receipts
  from public.payment_receipts
  where member_id = p_member_id
    and paid_on >= member_row.membership_start;

  legacy_collected := greatest(least(member_row.partial_paid_amount - cycle_receipts, member_row.fees_amount), 0);
  collected_total := legacy_collected + cycle_receipts;
  next_balance := greatest(member_row.fees_amount - collected_total, 0);
  if next_balance <= 0 then
    raise exception 'PAYMENT_ALREADY_SETTLED' using errcode = 'P0001';
  end if;
  if p_amount > next_balance then
    raise exception 'PAYMENT_EXCEEDS_BALANCE: ₹%', next_balance using errcode = 'P0001';
  end if;

  insert into public.payment_receipts (member_id, owner_user_id, receipt_no, paid_on, amount, method, note)
  values (p_member_id, p_owner_user_id, p_receipt_no, p_paid_on, p_amount, p_method, coalesce(p_note, ''))
  returning * into receipt_row;

  collected_total := least(collected_total + p_amount, member_row.fees_amount);
  next_balance := greatest(member_row.fees_amount - collected_total, 0);
  next_payment_status := case
    when collected_total >= member_row.fees_amount then 'Paid'
    when collected_total > 0 then 'Partially Paid'
    else 'Pending'
  end;
  next_member_status := case
    when member_row.status in ('Deleted', 'Suspended') then member_row.status
    when member_row.membership_due < p_today then 'Expired'
    when member_row.membership_due = p_today and next_payment_status <> 'Paid' then 'Expired'
    else 'Active'
  end;

  update public.members
  set partial_paid_amount = collected_total,
      balance_amount = next_balance,
      payment_status = next_payment_status,
      status = next_member_status
  where id = p_member_id
  returning * into member_row;

  return jsonb_build_object('member', to_jsonb(member_row), 'receipt', to_jsonb(receipt_row));
end;
$$;

revoke all on function public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date)
  from public, anon, authenticated;
grant execute on function public.collect_member_payment_atomic(uuid, uuid, date, numeric, text, text, text, date)
  to service_role;;

alter table public.renewal_history
  add column if not exists idempotency_key uuid,
  add column if not exists idempotency_payload jsonb;

create unique index if not exists idx_renewal_history_owner_idempotency_key
  on public.renewal_history(owner_user_id, idempotency_key)
  where idempotency_key is not null and owner_user_id is not null;

drop function if exists public.renew_member_atomic_idempotent(
  uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, text, date, uuid
);

create function public.renew_member_atomic_idempotent(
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
  p_payment_method text,
  p_renewed_on date,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  old_member public.members%rowtype;
  renewal_row public.renewal_history%rowtype;
  renewed_member public.members%rowtype;
  prior_balance numeric;
  request_payload jsonb;
begin
  if p_owner_user_id is null or p_idempotency_key is null then
    raise exception 'RENEWAL_REQUEST_KEY_REQUIRED' using errcode = 'P0001';
  end if;

  request_payload := jsonb_build_object(
    'memberId', p_member_id,
    'membershipStart', p_membership_start,
    'membershipDue', p_membership_due,
    'feesAmount', p_fees_amount,
    'planType', p_plan_type,
    'paymentStatus', p_payment_status,
    'partialPaidAmount', p_partial_paid_amount,
    'paymentMethod', p_payment_method
  );

  perform pg_advisory_xact_lock(hashtextextended(p_owner_user_id::text || ':' || p_idempotency_key::text, 0));

  select * into renewal_row
  from public.renewal_history
  where owner_user_id = p_owner_user_id
    and idempotency_key = p_idempotency_key;

  if found then
    if renewal_row.member_id <> p_member_id
      or renewal_row.idempotency_payload is distinct from request_payload then
      raise exception 'RENEWAL_REQUEST_KEY_REUSED' using errcode = 'P0001';
    end if;

    select * into renewed_member
    from public.members
    where id = p_member_id
      and owner_user_id = p_owner_user_id;
    if not found then
      raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
    end if;

    return jsonb_build_object('member', to_jsonb(renewed_member), 'idempotentReplay', true);
  end if;

  select * into old_member
  from public.members
  where id = p_member_id
    and owner_user_id = p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if old_member.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;
  if p_membership_due < p_membership_start then
    raise exception 'INVALID_MEMBERSHIP_DATES' using errcode = 'P0001';
  end if;
  if p_payment_method not in ('Cash', 'UPI', 'Card', 'Bank Transfer', 'Other') then
    raise exception 'INVALID_PAYMENT_METHOD' using errcode = 'P0001';
  end if;
  if p_payment_status not in ('Paid', 'Pending', 'Partially Paid') then
    raise exception 'INVALID_PAYMENT_STATUS' using errcode = 'P0001';
  end if;
  if p_fees_amount < 0 or p_partial_paid_amount < 0 or p_partial_paid_amount > p_fees_amount
    or p_balance_amount < 0 then
    raise exception 'INVALID_RENEWAL_AMOUNTS' using errcode = 'P0001';
  end if;
  if (p_payment_status = 'Paid' and p_partial_paid_amount <> p_fees_amount)
    or (p_payment_status = 'Pending' and p_partial_paid_amount <> 0)
    or (p_payment_status = 'Partially Paid' and (p_partial_paid_amount <= 0 or p_partial_paid_amount >= p_fees_amount)) then
    raise exception 'INVALID_RENEWAL_PAYMENT_STATE' using errcode = 'P0001';
  end if;
  if p_balance_amount <> greatest(p_fees_amount - p_partial_paid_amount, 0) then
    raise exception 'INVALID_RENEWAL_BALANCE' using errcode = 'P0001';
  end if;

  prior_balance := greatest(coalesce(old_member.balance_amount, 0), 0);

  insert into public.renewal_history (
    member_id, owner_user_id, old_plan_type, new_plan_type,
    old_start_date, old_due_date, new_start_date, new_due_date,
    amount, payment_status, renewed_on, idempotency_key, idempotency_payload
  ) values (
    old_member.id, old_member.owner_user_id, old_member.plan_type, p_plan_type,
    old_member.membership_start, old_member.membership_due, p_membership_start, p_membership_due,
    p_fees_amount, p_payment_status, p_renewed_on, p_idempotency_key, request_payload
  );

  update public.members
  set membership_start = p_membership_start,
      membership_due = p_membership_due,
      fees_amount = p_fees_amount,
      plan_type = p_plan_type,
      payment_status = p_payment_status,
      partial_paid_amount = p_partial_paid_amount,
      opening_balance_amount = prior_balance,
      balance_amount = prior_balance + p_balance_amount,
      status = p_status,
      sms_sent_3days = false
  where id = p_member_id
    and owner_user_id = p_owner_user_id
  returning * into renewed_member;

  if p_partial_paid_amount > 0 then
    insert into public.payment_receipts (
      member_id, owner_user_id, receipt_no, paid_on, amount, method, note, idempotency_key
    ) values (
      old_member.id, old_member.owner_user_id, p_receipt_no, p_renewed_on,
      p_partial_paid_amount, p_payment_method,
      format('Membership Renewal: %s plan (%s to %s)', p_plan_type, p_membership_start, p_membership_due),
      p_idempotency_key
    );
  end if;

  return jsonb_build_object('member', to_jsonb(renewed_member), 'idempotentReplay', false);
end;
$$;

revoke all on function public.renew_member_atomic_idempotent(
  uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, text, date, uuid
) from public, anon, authenticated;
grant execute on function public.renew_member_atomic_idempotent(
  uuid, uuid, date, date, numeric, text, text, numeric, numeric, text, text, text, date, uuid
) to service_role;;

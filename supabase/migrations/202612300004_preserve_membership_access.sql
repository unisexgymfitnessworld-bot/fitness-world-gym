-- Keep access through a previously valid cycle when the trainer books the next plan early.
alter table public.members add column if not exists previous_access_until date;

-- Older scheduled renewals did not record the old payment state. Restore coverage
-- before the last day of the old plan, where both paid and unpaid plans permit access.
with business_date as (
  select (now() at time zone 'Asia/Kolkata')::date as today
), coverage as (
  select distinct on (m.id) m.id, least(r.old_due_date - 1, m.membership_start - 1) as old_access_until
  from public.members m
  join public.renewal_history r on r.member_id = m.id and r.owner_user_id = m.owner_user_id
    and r.new_start_date = m.membership_start and r.new_due_date = m.membership_due
  cross join business_date d
  where m.status = 'Scheduled' and m.membership_start > d.today
    and r.renewed_on <= d.today and d.today >= r.old_start_date and d.today < r.old_due_date
  order by m.id, r.created_at desc, r.id desc
)
update public.members as m set previous_access_until = coverage.old_access_until
from coverage where m.id = coverage.id and m.previous_access_until is null;

create or replace function public.renew_member_atomic_idempotent(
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
  prior_access_until date;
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
  if old_member.status = 'Scheduled' and old_member.membership_start > p_renewed_on
    and exists (
      select from public.renewal_history
      where member_id = p_member_id and owner_user_id = p_owner_user_id
        and new_start_date = old_member.membership_start and new_due_date = old_member.membership_due
    ) then
    raise exception 'RENEWAL_ALREADY_SCHEDULED' using errcode = 'P0001';
  end if;
  if p_membership_start = old_member.membership_start and exists (
    select from public.renewal_history
    where member_id = p_member_id and owner_user_id = p_owner_user_id
      and new_start_date = old_member.membership_start and new_due_date = old_member.membership_due
  ) then
    raise exception 'RENEWAL_ALREADY_RECORDED' using errcode = 'P0001';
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
  if old_member.status in ('Active', 'Scheduled')
    and p_renewed_on between old_member.membership_start and old_member.membership_due
    and p_membership_start > p_renewed_on then
    prior_access_until := least(
      old_member.membership_due - case when old_member.payment_status = 'Paid' then 0 else 1 end,
      p_membership_start - 1
    );
    if prior_access_until < p_renewed_on then prior_access_until := null; end if;
  end if;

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
      previous_access_until = prior_access_until,
      status = case when old_member.status = 'Suspended' then 'Suspended' else p_status end,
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
) to service_role;

create or replace function public.create_attendance_atomic(
  p_member_id uuid,
  p_owner_user_id uuid,
  p_visit_date date,
  p_weight_kg numeric,
  p_today date
)
returns setof public.attendance
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  member_row public.members%rowtype;
  visit_in_membership boolean;
begin
  if p_owner_user_id is null then
    raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001';
  end if;

  select * into member_row
  from public.members
  where id = p_member_id
    and owner_user_id = p_owner_user_id
  for update;

  if not found then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if member_row.status = 'Deleted' then
    raise exception 'MEMBER_DELETED' using errcode = 'P0001';
  end if;

  if p_visit_date > p_today then
    raise exception 'VISIT_DATE_IN_FUTURE' using errcode = 'P0001';
  end if;

  visit_in_membership := p_visit_date between member_row.membership_start and member_row.membership_due;
  if not visit_in_membership then
    select exists (
      select 1
      from public.renewal_history
      where member_id = p_member_id
        and owner_user_id = p_owner_user_id
        and p_visit_date between old_start_date and old_due_date
    ) into visit_in_membership;
  end if;

  if not visit_in_membership then
    raise exception 'VISIT_OUTSIDE_MEMBERSHIP' using errcode = 'P0001';
  end if;

  if p_visit_date = p_today and not (
    member_row.status in ('Active', 'Scheduled') and (
      (p_today between member_row.membership_start and member_row.membership_due
        and (p_today < member_row.membership_due or member_row.payment_status = 'Paid'))
      or (member_row.status = 'Scheduled' and p_today < member_row.membership_start
        and coalesce(member_row.previous_access_until >= p_today, false))
    )
  ) then
    raise exception 'MEMBERSHIP_INACTIVE' using errcode = 'P0001';
  end if;

  if exists (
    select 1
    from public.attendance
    where member_id = p_member_id
      and visit_date = p_visit_date
  ) then
    raise exception 'VISIT_ALREADY_LOGGED' using errcode = 'P0001';
  end if;

  return query
  insert into public.attendance (member_id, visit_date, weight_kg)
  values (p_member_id, p_visit_date, p_weight_kg)
  returning *;
end;
$$;

revoke all on function public.create_attendance_atomic(uuid, uuid, date, numeric, date)
  from public, anon, authenticated;
grant execute on function public.create_attendance_atomic(uuid, uuid, date, numeric, date)
  to service_role;

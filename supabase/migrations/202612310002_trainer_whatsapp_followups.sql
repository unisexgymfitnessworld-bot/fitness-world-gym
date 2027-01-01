-- Preserve the original text and key for receipts already in flight.
alter table public.payment_receipt_deliveries add column receipt_document jsonb;

create or replace function public.queue_payment_receipt_delivery()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  target public.members%rowtype;
  shared_phone boolean;
begin
  select * into target from public.members where id = new.member_id and owner_user_id = new.owner_user_id;
  if not found or target.status = 'Deleted' or not target.whatsapp_receipt_opt_in then return new; end if;
  select exists (select from public.members other where other.owner_user_id = target.owner_user_id
    and other.phone = target.phone and other.id <> target.id and other.status <> 'Deleted') into shared_phone;

  insert into public.payment_receipt_deliveries (receipt_id, owner_user_id, member_id, recipient_phone,
    message_body, receipt_document, status, last_error_code)
  values (new.id, new.owner_user_id, target.id, target.phone,
    format('Hi %s, thank you for your payment to Fitness World. Your receipt %s for ₹%s is attached.',
      regexp_replace(left(target.name, 100), '[[:cntrl:]]+', ' ', 'g'), new.receipt_no, new.amount),
    jsonb_build_object('receiptNo', new.receipt_no, 'memberCode',
      case when target.reg_no ~ '^[A-Za-z0-9/_-]{1,64}$' then target.reg_no else target.id::text end,
      'amount', to_char(new.amount, 'FM999999990.00'), 'paidOn', new.paid_on, 'method', new.method),
    case when shared_phone then 'skipped' else 'pending' end,
    case when shared_phone then 'RECEIPT_SHARED_PHONE' end)
  on conflict (receipt_id) do nothing;
  return new;
end;
$$;

create table public.trainer_whatsapp_followup_settings (
  trainer_id uuid primary key references public.trainer_workspace_members(user_id) on delete cascade,
  phone text not null unique check (phone ~ '^91[6-9][0-9]{9}$'),
  verified_at timestamptz,
  challenge_hash bytea,
  challenge_expires_at timestamptz,
  daily_enabled boolean not null default false,
  check (not daily_enabled or verified_at is not null)
);

create table public.trainer_whatsapp_followup_deliveries (
  id uuid primary key default extensions.gen_random_uuid(),
  trainer_id uuid not null references public.trainer_whatsapp_followup_settings(trainer_id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  phone text not null,
  verified_at timestamptz not null,
  requested_manually boolean not null,
  day date not null,
  segment int not null,
  item_count int not null,
  content text not null check (length(content) <= 4096),
  status text not null default 'pending' check (status in ('pending','sending','sent','failed','unknown','skipped')),
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  attempts int not null default 0,
  lease_token uuid,
  lease_expires_at timestamptz,
  unique (trainer_id, day, phone, verified_at, segment)
);

create index trainer_whatsapp_followup_delivery_due on public.trainer_whatsapp_followup_deliveries (next_attempt_at)
  where status in ('pending','sending');

create table public.trainer_whatsapp_followup_actions (
  id uuid primary key default extensions.gen_random_uuid(),
  delivery_id uuid not null references public.trainer_whatsapp_followup_deliveries(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  code text not null unique default encode(extensions.gen_random_bytes(8), 'hex'),
  expected_balance numeric not null,
  expected_due date not null,
  receipt_id uuid references public.payment_receipts(id) on delete set null,
  paid_recorded_at timestamptz,
  checked_due_at timestamptz
);

alter table public.trainer_whatsapp_followup_settings enable row level security;
alter table public.trainer_whatsapp_followup_deliveries enable row level security;
alter table public.trainer_whatsapp_followup_actions enable row level security;
revoke all on public.trainer_whatsapp_followup_settings, public.trainer_whatsapp_followup_deliveries,
  public.trainer_whatsapp_followup_actions from public, anon, authenticated, service_role;

create function public.configure_trainer_whatsapp_followups(p_trainer uuid, p_mode text, p_phone text default null,
  p_code text default null, p_daily boolean default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  settings public.trainer_whatsapp_followup_settings%rowtype;
begin
  if not exists (select from public.trainer_workspace_members t join auth.users u on u.id = t.user_id
    where t.user_id = p_trainer and u.raw_app_meta_data->>'role' = 'trainer') then
    raise exception 'TRAINER_FOLLOWUP_WORKSPACE_REQUIRED';
  end if;
  if p_mode = 'link' then
    if p_phone is null or p_phone !~ '^91[6-9][0-9]{9}$' or p_code is null or p_code !~ '^[a-f0-9]{16}$' then
      raise exception 'INVALID_TRAINER_FOLLOWUP_LINK';
    end if;
    -- Reclaim expired unverified reservations without affecting verified numbers.
    delete from public.trainer_whatsapp_followup_settings
    where phone = p_phone and verified_at is null and challenge_expires_at < now();
    insert into public.trainer_whatsapp_followup_settings (trainer_id, phone, challenge_hash, challenge_expires_at)
    values (p_trainer, p_phone, extensions.digest(p_code, 'sha256'), now() + interval '15 minutes')
    on conflict (trainer_id) do update set phone = excluded.phone, challenge_hash = excluded.challenge_hash,
      challenge_expires_at = excluded.challenge_expires_at, verified_at = null, daily_enabled = false;
  elsif p_mode = 'daily' then
    update public.trainer_whatsapp_followup_settings set daily_enabled = coalesce(p_daily,false)
    where trainer_id = p_trainer and verified_at is not null;
    if not found then raise exception 'TRAINER_FOLLOWUP_LINK_REQUIRED'; end if;
  elsif p_mode = 'unlink' then
    -- Leave delivery history for deduplication. Revoke authorization immediately.
    update public.trainer_whatsapp_followup_settings set verified_at = null, daily_enabled = false,
      challenge_hash = null, challenge_expires_at = now() where trainer_id = p_trainer;
  elsif p_mode <> 'read' or p_mode is null then
    raise exception 'INVALID_TRAINER_FOLLOWUP_MODE';
  end if;
  select * into settings from public.trainer_whatsapp_followup_settings where trainer_id = p_trainer;
  return jsonb_build_object('verified', settings.verified_at is not null,
    'dailyEnabled', coalesce(settings.daily_enabled, false), 'phoneLast4', case when settings.verified_at is not null
      or settings.challenge_hash is not null then right(settings.phone, 4) end,
    'challengePending', coalesce(settings.challenge_hash is not null and settings.challenge_expires_at > now(), false));
end;
$$;

create function public.enqueue_trainer_whatsapp_followups(p_day date, p_site text, p_trainer uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  target record;
  item record;
  delivery uuid;
  code_value text;
  count_queued int := 0;
  segment_no int;
  total int;
begin
  if p_day is distinct from (now() at time zone 'Asia/Kolkata')::date or p_site is null
    or p_site !~ '^https://[A-Za-z0-9.-]+$' then raise exception 'INVALID_TRAINER_FOLLOWUP_CONTEXT'; end if;
  for target in select s.*, t.workspace_owner_user_id as owner_id
    from public.trainer_whatsapp_followup_settings s join public.trainer_workspace_members t on t.user_id = s.trainer_id
    join auth.users u on u.id = t.user_id
    where s.verified_at is not null and u.raw_app_meta_data->>'role' = 'trainer'
      and ((p_trainer is null and s.daily_enabled) or s.trainer_id = p_trainer)
    for update of s
  loop
    if exists (select from public.trainer_whatsapp_followup_deliveries d where d.trainer_id = target.trainer_id
      and d.day = p_day and d.phone = target.phone and d.verified_at = target.verified_at) then continue; end if;
    segment_no := 0;
    total := 0;
    delivery := null;
    for item in select m.id, m.reg_no, m.name, m.phone, m.balance_amount, m.membership_due,
      least(m.membership_due, coalesce(previous.expired_on, m.membership_due)) as due_on
      from public.members m left join lateral (
        select max(r.old_due_date) as expired_on from public.renewal_history r
        where r.member_id = m.id and r.owner_user_id = m.owner_user_id and m.opening_balance_amount > 0
      ) previous on true
      where m.owner_user_id = target.owner_id and m.status not in ('Deleted','Suspended') and m.balance_amount > 0
        and least(m.membership_due, coalesce(previous.expired_on, m.membership_due)) <= p_day + 2
      order by due_on, m.reg_no, m.id
    loop
      if total % 5 = 0 then
        segment_no := segment_no + 1;
        insert into public.trainer_whatsapp_followup_deliveries (trainer_id, owner_id, phone, verified_at,
          day, segment, item_count, content, requested_manually)
        values (target.trainer_id, target.owner_id, target.phone, target.verified_at, p_day, segment_no, 0,
          format('Fitness World | Fees to review | %s | Part %s%sOverdue and due in the next 2 days. Verify payment before recording it.%s', p_day, segment_no, chr(10), chr(10)), p_trainer is not null)
        returning id into delivery;
      end if;
      insert into public.trainer_whatsapp_followup_actions (delivery_id, member_id, expected_balance, expected_due)
      values (delivery, item.id, item.balance_amount, item.membership_due) returning code into code_value;
      update public.trainer_whatsapp_followup_deliveries set item_count = item_count + 1, content = content ||
        format('%1$s%2$s. %3$s (%4$s) | +91%5$s%1$sDue %6$s | INR %7$s%1$sReview: %8$s/?paymentMember=%9$s%1$sPaid: FW PAID %10$s <amount> <CASH|UPI|CARD|BANK|OTHER>%1$sStill due: FW DUE %10$s%1$s',
          chr(10), total + 1, regexp_replace(left(item.name, 80), '[[:cntrl:]]+', ' ', 'g'),
          regexp_replace(left(item.reg_no, 30), '[[:cntrl:]]+', ' ', 'g'), item.phone,
          item.due_on, item.balance_amount, p_site, item.id, upper(code_value)) where id = delivery;
      total := total + 1;
    end loop;
    count_queued := count_queued + total;
  end loop;
  return count_queued;
end;
$$;

create function public.claim_trainer_whatsapp_followup_deliveries()
returns table (id uuid, phone text, content text, lease_token uuid)
language plpgsql security definer set search_path = '' as $$
begin
  update public.trainer_whatsapp_followup_deliveries d set status = case when d.status='sending' then 'unknown' else 'skipped' end,
    lease_token = null, lease_expires_at = null
  where (d.status='pending' or (d.status='sending' and d.lease_expires_at <= now()))
    and (d.day < (now() at time zone 'Asia/Kolkata')::date or not exists (
      select from public.trainer_whatsapp_followup_settings s join public.trainer_workspace_members t on t.user_id=s.trainer_id
      join auth.users u on u.id=t.user_id where s.trainer_id=d.trainer_id and s.phone=d.phone and s.verified_at=d.verified_at
        and (d.requested_manually or s.daily_enabled) and t.workspace_owner_user_id=d.owner_id
        and u.raw_app_meta_data->>'role'='trainer'));
  return query with eligible as (
    select d.id from public.trainer_whatsapp_followup_deliveries d
    where d.day = (now() at time zone 'Asia/Kolkata')::date and d.next_attempt_at <= now()
      and (d.status='pending' or (d.status='sending' and d.lease_expires_at <= now()))
    order by d.created_at, d.segment limit 5 for update skip locked
  ) update public.trainer_whatsapp_followup_deliveries d set status='sending', attempts=d.attempts+1,
    lease_token=extensions.gen_random_uuid(), lease_expires_at=now()+interval '10 minutes'
  from eligible where d.id=eligible.id returning d.id,d.phone,d.content,d.lease_token;
end;
$$;

create function public.finish_trainer_whatsapp_followup_delivery(p_id uuid, p_lease uuid, p_status text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_status is null or p_status not in ('sent','pending','failed','unknown') then raise exception 'INVALID_FOLLOWUP_STATUS'; end if;
  update public.trainer_whatsapp_followup_deliveries d set status=p_status, lease_token=null, lease_expires_at=null,
    next_attempt_at=now()+make_interval(mins=>least(180, 5 * power(2,least(d.attempts-1,6))::int))
  where d.id=p_id and d.status='sending' and d.lease_token=p_lease;
  return found;
end;
$$;

create function public.apply_trainer_whatsapp_reply(p_phone text, p_action text, p_code text,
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
    update public.trainer_whatsapp_followup_settings s set verified_at=now(), challenge_hash=null, challenge_expires_at=null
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

revoke all on function public.configure_trainer_whatsapp_followups(uuid,text,text,text,boolean),
  public.enqueue_trainer_whatsapp_followups(date,text,uuid), public.claim_trainer_whatsapp_followup_deliveries(),
  public.finish_trainer_whatsapp_followup_delivery(uuid,uuid,text),
  public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.configure_trainer_whatsapp_followups(uuid,text,text,text,boolean),
  public.enqueue_trainer_whatsapp_followups(date,text,uuid), public.claim_trainer_whatsapp_followup_deliveries(),
  public.finish_trainer_whatsapp_followup_delivery(uuid,uuid,text),
  public.apply_trainer_whatsapp_reply(text,text,text,numeric,text,text,timestamptz) to service_role;

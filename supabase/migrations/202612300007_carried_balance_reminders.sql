-- An unpaid amount carried into a renewal keeps its prior plan's reminder window.
-- The existing ledger aggregates previous balances. Use the last recorded expiry
-- to avoid treating all carried fees as overdue before that plan reaches its grace period.
create function public.overdue_balance_reminder_date(p_member public.members, p_today date)
returns date
language sql
stable
set search_path = ''
as $$
  with due_dates as (
    select least(
      case when p_member.balance_amount > p_member.opening_balance_amount
        then p_member.membership_due end,
      case when p_member.opening_balance_amount > 0 then (
        select history.old_due_date
        from public.renewal_history as history
        where history.member_id = p_member.id and history.owner_user_id = p_member.owner_user_id
          and history.new_start_date = p_member.membership_start and history.new_due_date = p_member.membership_due
        order by history.created_at desc nulls last, history.id desc
        limit 1
      ) end
    ) as due_date
    where p_member.status in ('Active', 'Expired', 'Scheduled') and p_member.balance_amount > 0
  )
  select due_date + ((p_today - due_date) / 7) * 7
  from due_dates
  where due_date <= p_today - 7;
$$;

revoke all on function public.overdue_balance_reminder_date(public.members, date) from public, anon, authenticated;
grant execute on function public.overdue_balance_reminder_date(public.members, date) to service_role;

create function public.list_overdue_balance_reminder_members(p_today date)
returns table (
  id uuid, owner_user_id uuid, phone text, sms_reminder_opt_in boolean,
  whatsapp_reminder_opt_in boolean, scheduled_for date
)
language sql
stable
security definer
set search_path = ''
as $$
  select member.id, member.owner_user_id, member.phone, member.sms_reminder_opt_in,
    member.whatsapp_reminder_opt_in, reminder.scheduled_for
  from public.members as member
  cross join lateral (
    select public.overdue_balance_reminder_date(member, p_today) as scheduled_for
  ) as reminder
  where member.owner_user_id is not null and member.balance_amount > 0
    and member.status in ('Active', 'Expired', 'Scheduled')
    and (member.sms_reminder_opt_in or member.whatsapp_reminder_opt_in)
    and reminder.scheduled_for is not null
  order by member.id;
$$;

revoke all on function public.list_overdue_balance_reminder_members(date) from public, anon, authenticated;
grant execute on function public.list_overdue_balance_reminder_members(date) to service_role;

create or replace function public.claim_notification_delivery(
  p_owner_user_id uuid,
  p_member_id uuid,
  p_reminder_type text,
  p_channel text,
  p_scheduled_for date
)
returns table (delivery_id uuid, lease_token uuid, attempt_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.members%rowtype;
  today_ist date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if p_owner_user_id is null then raise exception 'WORKSPACE_OWNER_REQUIRED' using errcode = 'P0001'; end if;
  if p_scheduled_for is null or p_scheduled_for > today_ist or p_reminder_type is null or p_channel is null or
     (p_reminder_type <> 'balance_overdue' and p_scheduled_for < today_ist - 7) or
     p_reminder_type not in ('renewal_3day', 'renewal_due', 'balance_overdue') or
     p_channel not in ('sms', 'whatsapp') then
    raise exception 'INVALID_NOTIFICATION_DELIVERY' using errcode = 'P0001';
  end if;
  select * into member_row from public.members
    where id = p_member_id and owner_user_id = p_owner_user_id for update;
  if not found then return; end if;
  if p_reminder_type <> 'balance_overdue' and member_row.status not in ('Active', 'Expired') then return; end if;
  if p_reminder_type = 'renewal_3day' and member_row.membership_due <> p_scheduled_for + 3 then return; end if;
  if p_reminder_type = 'renewal_due' and member_row.membership_due <> p_scheduled_for then return; end if;
  if p_reminder_type = 'balance_overdue' then
    if public.overdue_balance_reminder_date(member_row, today_ist) is distinct from p_scheduled_for then
      return;
    end if;
    -- Settling a prior balance can shift the cadence to the current plan.
    -- Avoid a second message for another slot inside the same seven-day window.
    if exists (
      select from public.notification_deliveries as recent
      where recent.owner_user_id = p_owner_user_id and recent.member_id = p_member_id
        and recent.reminder_type = 'balance_overdue' and recent.channel = p_channel
        and recent.scheduled_for between p_scheduled_for - 6 and p_scheduled_for + 6
        and recent.scheduled_for <> p_scheduled_for and recent.status in ('sending', 'sent', 'unknown')
    ) then return; end if;
  end if;
  if (p_channel = 'sms' and not member_row.sms_reminder_opt_in) or
     (p_channel = 'whatsapp' and not member_row.whatsapp_reminder_opt_in) then return; end if;

  insert into public.notification_deliveries(owner_user_id, member_id, reminder_type, channel, scheduled_for)
  values (p_owner_user_id, p_member_id, p_reminder_type, p_channel, p_scheduled_for)
  on conflict (owner_user_id, member_id, reminder_type, channel, scheduled_for) do nothing;

  update public.notification_deliveries as delivery
  set status = case when delivery.channel = 'whatsapp' then 'pending' else 'unknown' end,
      lease_token = null, lease_expires_at = null,
      last_error_code = case when delivery.channel = 'whatsapp' then 'DELIVERY_RETRY_AFTER_LEASE' else 'DELIVERY_RESULT_UNKNOWN' end,
      next_attempt_at = now(), updated_at = now()
  where delivery.owner_user_id = p_owner_user_id and delivery.member_id = p_member_id
    and delivery.reminder_type = p_reminder_type and delivery.channel = p_channel
    and delivery.scheduled_for = p_scheduled_for and delivery.status = 'sending'
    and delivery.lease_expires_at <= now();

  return query update public.notification_deliveries as delivery
  set status = 'sending', attempt_count = delivery.attempt_count + 1,
      lease_token = extensions.gen_random_uuid(), lease_expires_at = now() + interval '10 minutes',
      next_attempt_at = now(), last_error_code = null, updated_at = now()
  where delivery.owner_user_id = p_owner_user_id and delivery.member_id = p_member_id
    and delivery.reminder_type = p_reminder_type and delivery.channel = p_channel
    and delivery.scheduled_for = p_scheduled_for and delivery.status = 'pending'
    and delivery.next_attempt_at <= now()
  returning delivery.id, delivery.lease_token, delivery.attempt_count;
end;
$$;

revoke all on function public.claim_notification_delivery(uuid, uuid, text, text, date) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(uuid, uuid, text, text, date) to service_role;

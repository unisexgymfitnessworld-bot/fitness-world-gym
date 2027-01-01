create or replace function public.enqueue_trainer_whatsapp_followups(p_day date, p_site text, p_trainer uuid default null)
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
      where m.owner_user_id = target.owner_id and m.status not in ('Deleted','Suspended') and (m.balance_amount > 0 or m.membership_due <= p_day + 2)
        and (m.membership_due <= p_day + 2 or (m.balance_amount > 0 and previous.expired_on <= p_day + 2))
      order by due_on, m.reg_no, m.id
    loop
      if total % 5 = 0 then
        segment_no := segment_no + 1;
        insert into public.trainer_whatsapp_followup_deliveries (trainer_id, owner_id, phone, verified_at,
          day, segment, item_count, content, requested_manually)
        values (target.trainer_id, target.owner_id, target.phone, target.verified_at, p_day, segment_no, 0,
          format('Fitness World | Members to review | %s | Part %s%sOverdue and due in the next 2 days. Update payments and renewals in the app.%s', p_day, segment_no, chr(10), chr(10)), p_trainer is not null)
        returning id into delivery;
      end if;
      update public.trainer_whatsapp_followup_deliveries set item_count = item_count + 1, content = content ||
        format('%1$s%2$s. %3$s (%4$s) | +91%5$s%1$sRenewal due %6$s | Balance INR %7$s%1$sOpen: %8$s/?paymentMember=%9$s%1$s',
          chr(10), total + 1, regexp_replace(left(item.name, 80), '[[:cntrl:]]+', ' ', 'g'),
          regexp_replace(left(item.reg_no, 30), '[[:cntrl:]]+', ' ', 'g'), item.phone,
          item.due_on, item.balance_amount, p_site, item.id) where id = delivery;
      total := total + 1;
    end loop;
    count_queued := count_queued + total;
  end loop;
  return count_queued;
end;
$$;


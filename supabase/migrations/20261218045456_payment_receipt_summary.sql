create or replace function public.payment_receipt_summary_for_trainer(
  p_owner_user_id uuid,
  p_range_start date,
  p_range_end date,
  p_current_month_start date,
  p_current_month_end date,
  p_selected_month_start date,
  p_selected_month_end date
)
returns jsonb
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select jsonb_build_object(
    'allTimeCollectedAmount', coalesce(sum(receipt.amount), 0),
    'thisMonthCollectedAmount', coalesce(sum(receipt.amount) filter (
      where receipt.paid_on >= p_current_month_start
        and receipt.paid_on < p_current_month_end
    ), 0),
    'rangeCollectedAmount', coalesce(sum(receipt.amount) filter (
      where p_range_start is null
         or (receipt.paid_on >= p_range_start and receipt.paid_on < p_range_end)
    ), 0),
    'rangeMemberIds', coalesce(jsonb_agg(distinct receipt.member_id) filter (
      where p_range_start is null
         or (receipt.paid_on >= p_range_start and receipt.paid_on < p_range_end)
    ), '[]'::jsonb),
    'monthCollectedAmount', coalesce(sum(receipt.amount) filter (
      where p_selected_month_start is not null
        and receipt.paid_on >= p_selected_month_start
        and receipt.paid_on < p_selected_month_end
    ), 0),
    'monthReceiptCount', count(*) filter (
      where p_selected_month_start is not null
        and receipt.paid_on >= p_selected_month_start
        and receipt.paid_on < p_selected_month_end
    ),
    'monthMemberCount', count(distinct receipt.member_id) filter (
      where p_selected_month_start is not null
        and receipt.paid_on >= p_selected_month_start
        and receipt.paid_on < p_selected_month_end
    )
  )
  from public.payment_receipts as receipt
  where receipt.owner_user_id = p_owner_user_id;
$$;

revoke all on function public.payment_receipt_summary_for_trainer(uuid, date, date, date, date, date, date)
  from public, anon, authenticated;
grant execute on function public.payment_receipt_summary_for_trainer(uuid, date, date, date, date, date, date)
  to service_role;;

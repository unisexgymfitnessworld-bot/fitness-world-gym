-- Payment receipts use WhatsApp PDF only, subject to the member's WhatsApp receipt consent.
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

-- Existing unsent email/SMS receipt jobs must never be delivered after switching channels.
update public.payment_receipt_channel_deliveries
set status = 'skipped', last_error_code = 'WHATSAPP_PDF_ONLY', lease_token = null,
    lease_expires_at = null, updated_at = now()
where status in ('pending', 'failed');

create or replace function public.queue_member_receipt_channel_deliveries()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  return new;
end;
$$;

-- A trainer must re-enable reports after verifying a personal WhatsApp destination.
update public.gym_owner_report_settings
set monthly_report_enabled = false, email_enabled = false, whatsapp_enabled = true,
    whatsapp_recipient = null, updated_at = now();
update public.gym_owner_report_deliveries
set status = 'failed', last_error_code = 'REPORT_REVERIFICATION_REQUIRED',
    next_attempt_at = 'infinity'::timestamptz, lease_token = null,
    lease_expires_at = null, updated_at = now()
where status in ('pending', 'failed')
   or (status = 'sending' and lease_expires_at <= now());


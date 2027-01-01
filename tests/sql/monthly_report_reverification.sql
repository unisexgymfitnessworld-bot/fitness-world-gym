begin;

insert into auth.users(id) values ('6ac4767e-39b6-4c88-bd8e-9044a28ac736');
insert into public.gym_owner_report_settings (
  workspace_owner_user_id, updated_by_user_id, monthly_report_enabled,
  email_enabled, whatsapp_enabled, whatsapp_recipient, next_report_period_start
) values (
  '6ac4767e-39b6-4c88-bd8e-9044a28ac736', '6ac4767e-39b6-4c88-bd8e-9044a28ac736',
  true, true, true, '+918940997955', '2026-12-01'
);
insert into public.gym_owner_monthly_reports (
  id, workspace_owner_user_id, period_start, report_payload
) values (
  '0c85b565-25f2-422d-869a-d2c2d43a72db', '6ac4767e-39b6-4c88-bd8e-9044a28ac736',
  '2026-12-01', '{}'
);
insert into public.gym_owner_report_deliveries (
  id, report_id, workspace_owner_user_id, channel, recipient, segment_number,
  content, content_hash
) values (
  '64c22e32-ded3-4801-b123-a27eef4a306f', '0c85b565-25f2-422d-869a-d2c2d43a72db',
  '6ac4767e-39b6-4c88-bd8e-9044a28ac736', 'whatsapp', '+918940997955', 1,
  'Old report must not send', 'test-hash'
);

\i supabase/migrations/202612310004_whatsapp_pdf_receipts_only.sql

do $$
begin
  if exists (select 1 from public.gym_owner_report_settings
      where workspace_owner_user_id = '6ac4767e-39b6-4c88-bd8e-9044a28ac736'
        and (monthly_report_enabled or email_enabled or whatsapp_recipient is not null)) then
    raise exception 'Monthly report destination was not reset';
  end if;
  if not exists (select 1 from public.gym_owner_report_deliveries
      where id = '64c22e32-ded3-4801-b123-a27eef4a306f'
        and status = 'failed' and next_attempt_at = 'infinity'::timestamptz) then
    raise exception 'Old queued report can still be retried';
  end if;
end;
$$;

rollback;

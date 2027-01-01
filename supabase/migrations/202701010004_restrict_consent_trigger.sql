-- Trigger execution does not require direct RPC access to its function.
revoke all on function public.record_member_reminder_consent_event()
  from public, anon, authenticated;

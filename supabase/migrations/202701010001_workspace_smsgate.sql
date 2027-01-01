create table if not exists public.gym_smsgate_settings (
  workspace_owner_user_id uuid primary key references auth.users(id) on delete cascade,
  encrypted_credentials text not null,
  updated_at timestamptz not null default now()
);
alter table public.gym_smsgate_settings enable row level security;
revoke all on public.gym_smsgate_settings from public, anon, authenticated;
grant select, insert, update, delete on public.gym_smsgate_settings to service_role;

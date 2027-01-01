-- Store gateway health independently of the Altare app so a restart does not erase incidents.
create table if not exists public.gateway_health_state (
  id integer primary key default 1 check (id = 1),
  status text not null check (status in ('connected','disconnected','unavailable','unconfigured')),
  checked_at timestamptz not null default now(),
  last_connected_at timestamptz,
  failure_count integer not null default 0,
  active_incident_id uuid,
  incident_started_at timestamptz,
  last_metrics_at timestamptz,
  uptime_seconds integer,
  memory_rss_mb integer,
  disk_total_mb bigint,
  disk_free_mb bigint
);
alter table public.gateway_health_state
  add column if not exists last_metrics_at timestamptz,
  add column if not exists uptime_seconds integer,
  add column if not exists memory_rss_mb integer,
  add column if not exists disk_total_mb bigint,
  add column if not exists disk_free_mb bigint;

create table if not exists public.gateway_health_alert_deliveries (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null,
  recipient_email text not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts integer not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (incident_id, recipient_email)
);

alter table public.gateway_health_state enable row level security;
alter table public.gateway_health_alert_deliveries enable row level security;
revoke all on public.gateway_health_state, public.gateway_health_alert_deliveries from public, anon, authenticated;
grant select, insert, update on public.gateway_health_state to service_role;
grant select, insert, update on public.gateway_health_alert_deliveries to service_role;

drop function if exists public.record_gateway_health_check(text);
create or replace function public.record_gateway_health_check(
  p_status text, p_uptime_seconds integer default null, p_memory_rss_mb integer default null,
  p_disk_total_mb bigint default null, p_disk_free_mb bigint default null)
returns public.gateway_health_state
language plpgsql security definer set search_path = '' as $$
declare current_state public.gateway_health_state;
begin
  if p_status not in ('connected','disconnected','unavailable','unconfigured') then
    raise exception 'Invalid gateway state';
  end if;
  if p_uptime_seconds < 0 or p_memory_rss_mb < 0 or p_disk_total_mb < 0 or p_disk_free_mb < 0
     or (p_disk_total_mb is not null and p_disk_free_mb > p_disk_total_mb) then
    raise exception 'Invalid gateway metrics';
  end if;
  insert into public.gateway_health_state (id,status) values (1,'unconfigured')
  on conflict (id) do nothing;
  select * into current_state from public.gateway_health_state where id=1 for update;
  update public.gateway_health_state set
    status=p_status,
    checked_at=now(),
    last_connected_at=case when p_status='connected' then now() else last_connected_at end,
    failure_count=case when p_status in ('disconnected','unavailable') then failure_count+1 else 0 end,
    active_incident_id=case
      when p_status in ('connected','unconfigured') then null
      when failure_count+1 >= 2 then coalesce(active_incident_id,gen_random_uuid())
      else active_incident_id end,
    incident_started_at=case
      when p_status in ('connected','unconfigured') then null
      when failure_count+1 >= 2 then coalesce(incident_started_at,now())
      else incident_started_at end,
    last_metrics_at=case when p_uptime_seconds is not null then now() else last_metrics_at end,
    uptime_seconds=coalesce(p_uptime_seconds,uptime_seconds),
    memory_rss_mb=coalesce(p_memory_rss_mb,memory_rss_mb),
    disk_total_mb=coalesce(p_disk_total_mb,disk_total_mb),
    disk_free_mb=coalesce(p_disk_free_mb,disk_free_mb)
  where id=1 returning * into current_state;
  return current_state;
end;
$$;
revoke all on function public.record_gateway_health_check(text,integer,integer,bigint,bigint) from public, anon, authenticated;
grant execute on function public.record_gateway_health_check(text,integer,integer,bigint,bigint) to service_role;

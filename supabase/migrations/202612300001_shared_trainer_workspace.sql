-- Keep the existing owner_user_id tenant key, and map multiple owner logins to
-- one canonical owner account. The developer chooses the primary account once
-- after migration; no auth user ID is guessed or merged automatically.
create table if not exists public.trainer_workspace_members (
  user_id uuid primary key references auth.users(id) on delete restrict,
  workspace_owner_user_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_trainer_workspace_members_workspace
  on public.trainer_workspace_members(workspace_owner_user_id, user_id);

alter table public.trainer_workspace_members enable row level security;
revoke all privileges on table public.trainer_workspace_members from public, anon, authenticated;
grant select, insert, update, delete on table public.trainer_workspace_members to service_role;
drop policy if exists "trainer workspace members backend only" on public.trainer_workspace_members;
create policy "trainer workspace members backend only"
  on public.trainer_workspace_members for all
  to service_role using (true) with check (true);

create or replace function public.link_fitness_world_owner_accounts(
  p_primary_owner_user_id uuid,
  p_secondary_owner_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  primary_workspace uuid;
  secondary_workspace uuid;
  moved_members integer := 0;
  moved_receipts integer := 0;
  moved_renewals integer := 0;
  moved_closures integer := 0;
  moved_unique_closures integer := 0;
  moved_consent_events integer := 0;
  moved_deliveries integer := 0;
  moved_message_events integer := 0;
  receipt_row record;
  replacement_receipt_no text;
  suffix integer;
begin
  if p_primary_owner_user_id is null or p_secondary_owner_user_id is null or
     p_primary_owner_user_id = p_secondary_owner_user_id then
    raise exception 'TWO_DIFFERENT_OWNER_ACCOUNTS_REQUIRED' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    least(p_primary_owner_user_id::text, p_secondary_owner_user_id::text) || ':' ||
    greatest(p_primary_owner_user_id::text, p_secondary_owner_user_id::text), 0
  ));

  if not exists (
    select 1 from auth.users
    where id = p_primary_owner_user_id and raw_app_meta_data->>'role' = 'trainer'
  ) or not exists (
    select 1 from auth.users
    where id = p_secondary_owner_user_id and raw_app_meta_data->>'role' = 'trainer'
  ) then
    raise exception 'OWNER_ACCOUNTS_REQUIRED' using errcode = 'P0001';
  end if;

  select workspace_owner_user_id into primary_workspace
  from public.trainer_workspace_members
  where user_id = p_primary_owner_user_id;
  primary_workspace := coalesce(primary_workspace, p_primary_owner_user_id);
  if primary_workspace <> p_primary_owner_user_id then
    raise exception 'PRIMARY_ACCOUNT_MUST_BE_WORKSPACE_OWNER' using errcode = 'P0001';
  end if;

  select workspace_owner_user_id into secondary_workspace
  from public.trainer_workspace_members
  where user_id = p_secondary_owner_user_id;
  secondary_workspace := coalesce(secondary_workspace, p_secondary_owner_user_id);
  if secondary_workspace not in (p_secondary_owner_user_id, p_primary_owner_user_id) then
    raise exception 'OWNER_ALREADY_LINKED_TO_ANOTHER_WORKSPACE' using errcode = 'P0001';
  end if;

  if secondary_workspace <> p_primary_owner_user_id then
    -- Preserve idempotency keys. A collision indicates a broken/reused client
    -- key and must be reviewed rather than silently rewritten.
    if exists (
      select 1 from public.payment_receipts source
      join public.payment_receipts target
        on target.owner_user_id = p_primary_owner_user_id
       and target.idempotency_key = source.idempotency_key
      where source.owner_user_id = secondary_workspace
        and source.idempotency_key is not null
    ) or exists (
      select 1 from public.renewal_history source
      join public.renewal_history target
        on target.owner_user_id = p_primary_owner_user_id
       and target.idempotency_key = source.idempotency_key
      where source.owner_user_id = secondary_workspace
        and source.idempotency_key is not null
    ) then
      raise exception 'WORKSPACE_IDEMPOTENCY_COLLISION_REQUIRES_REVIEW' using errcode = 'P0001';
    end if;

    -- Receipt numbers are unique within an owner scope. Retain both ledgers
    -- and suffix only the colliding source receipt with its immutable row ID.
    for receipt_row in
      select source.id, source.receipt_no
      from public.payment_receipts source
      where source.owner_user_id = secondary_workspace
        and exists (
          select 1 from public.payment_receipts target
          where target.owner_user_id = p_primary_owner_user_id
            and target.receipt_no = source.receipt_no
        )
      for update
    loop
      replacement_receipt_no := left(receipt_row.receipt_no, 160) || '-M-' || left(replace(receipt_row.id::text, '-', ''), 8);
      suffix := 1;
      while exists (
        select 1 from public.payment_receipts receipt
        where receipt.owner_user_id in (p_primary_owner_user_id, secondary_workspace)
          and receipt.id <> receipt_row.id
          and receipt.receipt_no = replacement_receipt_no
      ) loop
        suffix := suffix + 1;
        replacement_receipt_no := left(receipt_row.receipt_no, 150) || '-M-' || left(replace(receipt_row.id::text, '-', ''), 8) || '-' || suffix::text;
      end loop;
      update public.payment_receipts
      set receipt_no = replacement_receipt_no
      where id = receipt_row.id;
    end loop;

    delete from public.gym_closures source
    where source.owner_user_id = secondary_workspace
      and exists (
        select 1 from public.gym_closures target
        where target.owner_user_id = p_primary_owner_user_id
          and target.closure_date = source.closure_date
      );
    get diagnostics moved_closures = row_count;
    update public.gym_closures
    set owner_user_id = p_primary_owner_user_id
    where owner_user_id = secondary_workspace;
    get diagnostics moved_unique_closures = row_count;
    moved_closures := moved_closures + moved_unique_closures;

    update public.members set owner_user_id = p_primary_owner_user_id where owner_user_id = secondary_workspace;
    get diagnostics moved_members = row_count;
    update public.payment_receipts set owner_user_id = p_primary_owner_user_id where owner_user_id = secondary_workspace;
    get diagnostics moved_receipts = row_count;
    update public.renewal_history set owner_user_id = p_primary_owner_user_id where owner_user_id = secondary_workspace;
    get diagnostics moved_renewals = row_count;
    update public.notification_consent_events set owner_user_id = p_primary_owner_user_id where owner_user_id = secondary_workspace;
    get diagnostics moved_consent_events = row_count;
    update public.notification_deliveries set owner_user_id = p_primary_owner_user_id where owner_user_id = secondary_workspace;
    get diagnostics moved_deliveries = row_count;
    update public.notification_message_events set owner_user_id = p_primary_owner_user_id where owner_user_id = secondary_workspace;
    get diagnostics moved_message_events = row_count;
  end if;

  insert into public.trainer_workspace_members (user_id, workspace_owner_user_id)
  values
    (p_primary_owner_user_id, p_primary_owner_user_id),
    (p_secondary_owner_user_id, p_primary_owner_user_id)
  on conflict (user_id) do update
  set workspace_owner_user_id = excluded.workspace_owner_user_id,
      updated_at = now();

  return jsonb_build_object(
    'workspaceOwnerUserId', p_primary_owner_user_id,
    'ownerAccounts', 2,
    'members', moved_members,
    'receipts', moved_receipts,
    'renewals', moved_renewals,
    'gymClosures', moved_closures,
    'consentEvents', moved_consent_events,
    'notificationDeliveries', moved_deliveries,
    'messageEvents', moved_message_events
  );
end;
$$;

revoke all on function public.link_fitness_world_owner_accounts(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.link_fitness_world_owner_accounts(uuid, uuid)
  to service_role;

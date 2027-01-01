create table public.member_signup_requests (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  payload_digest bytea not null,
  member_ids uuid[] not null,
  created_at timestamptz not null default now(),
  primary key (owner_user_id, request_id)
);

alter table public.member_signup_requests enable row level security;
revoke all on public.member_signup_requests from public, anon, authenticated, service_role;

create function public.create_members_idempotent(
  p_owner_user_id uuid, p_members jsonb, p_paid_on date, p_receipt_nos text[], p_request_id uuid
)
returns setof public.members
language plpgsql
security definer
set search_path = ''
as $$
declare
  request_digest bytea;
  saved public.member_signup_requests%rowtype;
  member_row public.members%rowtype;
  created_ids uuid[] := array[]::uuid[];
begin
  if p_owner_user_id is null or p_request_id is null then
    raise exception 'MEMBER_SIGNUP_REQUEST_REQUIRED';
  end if;
  if p_members is null or jsonb_typeof(p_members) <> 'array' then
    raise exception 'MEMBER_INPUT_REQUIRED';
  end if;
  if jsonb_array_length(p_members) not between 1 and 2 then
    raise exception 'MEMBER_INPUT_REQUIRED';
  end if;

  select extensions.digest(jsonb_agg(input.value - 'status' order by input.ordinality)::text, 'sha256')
  into request_digest
  from jsonb_array_elements(p_members) with ordinality as input(value, ordinality);

  perform pg_advisory_xact_lock(hashtextextended(p_owner_user_id::text || ':signup:' || p_request_id::text, 0));
  select * into saved from public.member_signup_requests
  where owner_user_id = p_owner_user_id and request_id = p_request_id;
  if found then
    if saved.payload_digest is distinct from request_digest then
      raise exception 'MEMBER_SIGNUP_REQUEST_REUSED';
    end if;
    if (select count(*) from public.members where owner_user_id = p_owner_user_id and id = any(saved.member_ids))
      <> cardinality(saved.member_ids) then
      raise exception 'MEMBER_SIGNUP_ALREADY_PROCESSED';
    end if;

    return query
    select m.* from unnest(saved.member_ids) with ordinality as ids(id, ordinality)
    join public.members m on m.id = ids.id and m.owner_user_id = p_owner_user_id
    order by ids.ordinality;
    return;
  end if;

  for member_row in select * from public.create_members_atomic(p_owner_user_id, p_members, p_paid_on, p_receipt_nos)
  loop
    created_ids := array_append(created_ids, member_row.id);
    return next member_row;
  end loop;

  insert into public.member_signup_requests (owner_user_id, request_id, payload_digest, member_ids)
  values (p_owner_user_id, p_request_id, request_digest, created_ids);
end;
$$;

revoke all on function public.create_members_idempotent(uuid, jsonb, date, text[], uuid) from public, anon, authenticated;
grant execute on function public.create_members_idempotent(uuid, jsonb, date, text[], uuid) to service_role;

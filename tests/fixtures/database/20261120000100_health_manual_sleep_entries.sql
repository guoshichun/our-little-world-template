-- V2 REVIEW DRAFT. Kept outside supabase/migrations. Do not apply before approval.
-- Requires the existing health foundation and both Phase 1 read RPCs.
-- Creates no login role, credentials, fixture rows or public write RPC.
begin;
set local search_path = pg_catalog;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $preflight$
declare
  relation text;
  profile_table oid := to_regclass('health_private.health_profiles');
  allowlist oid := to_regclass('public.authorized_users');
  account_column smallint;
  profile_column smallint;
  allowlist_column smallint;
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'PostgreSQL 15 or newer is required';
  end if;
  foreach relation in array array[
    'public.authorized_users', 'health_private.health_profiles',
    'health_private.sleep_records', 'health_private.audit_logs', 'health_private.health_samples',
    'health_private.sync_batches', 'health_private.upload_credentials', 'health_private.health_devices'
  ] loop
    if not exists (
      select 1 from pg_class where oid = to_regclass(relation)
        and relkind = 'r' and relrowsecurity and relforcerowsecurity
    ) then
      raise exception 'Missing prerequisite or forced RLS: %', relation;
    end if;
  end loop;

  select attnum into account_column from pg_attribute
  where attrelid = profile_table and attname = 'account_user_id'
    and not attisdropped and atttypid = 'uuid'::regtype and attnotnull;
  select attnum into profile_column from pg_attribute
  where attrelid = profile_table and attname = 'profile_id'
    and not attisdropped and atttypid = 'uuid'::regtype and attnotnull;
  select attnum into allowlist_column from pg_attribute
  where attrelid = allowlist and attname = 'user_id'
    and not attisdropped and atttypid = 'uuid'::regtype and attnotnull;
  if account_column is null or profile_column is null or allowlist_column is null
     or not exists (
       select 1 from pg_constraint where conrelid = profile_table and contype in ('p', 'u')
       and conkey = array[account_column, profile_column] and convalidated and not condeferrable
     ) or not exists (
       select 1 from pg_constraint where conrelid = allowlist and contype = 'p'
       and conkey = array[allowlist_column] and convalidated and not condeferrable
     ) then
    raise exception 'The existing profile and allowlist keys do not match this draft';
  end if;
  if exists (
    select 1 from pg_policy
    where polrelid in (allowlist, profile_table) and polcmd in ('w', '*')
      and 0::oid = any (polroles)
  ) then
    raise exception 'Existing PUBLIC writes may conflict with the new lock-only policies';
  end if;

  foreach relation in array array[
    'public.list_health_profiles()', 'public.list_health_sleep_records(uuid)'
  ] loop
    if not exists (
      select 1 from pg_proc where oid = to_regprocedure(relation) and not prosecdef
        and has_function_privilege('authenticated', oid, 'EXECUTE')
        and not has_function_privilege('anon', oid, 'EXECUTE')
    ) then
      raise exception 'Phase 1 read RPC missing or has unexpected access: %', relation;
    end if;
  end loop;
  if to_regprocedure('health_private.begin_profile_delete(uuid,uuid,bigint,uuid)') is null
     or to_regprocedure('health_private.finish_profile_delete(uuid,uuid,bigint,uuid)') is null then
    raise exception 'Expected Phase 1 private deletion routines are missing';
  end if;
end;
$preflight$;

create role health_manual_sleep_api nologin noinherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls;
create role health_manual_sleep_exec nologin noinherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls;
create role health_profile_delete_api nologin noinherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls;
create role health_profile_purge_api nologin noinherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls;
create role health_profile_delete_exec nologin noinherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls;
create role health_manual_retention_admin nologin noinherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls;
-- Keep function ownership manageable by the dedicated DDL operator. The app
-- login (provisioned separately) must never inherit or be able to SET this role.
do $role_grant$
begin
  if current_setting('server_version_num')::integer >= 160000 then
    execute 'grant health_manual_sleep_exec to current_user with set true';
    execute 'grant health_profile_delete_exec to current_user with set true';
  else
    execute 'grant health_manual_sleep_exec to current_user';
    execute 'grant health_profile_delete_exec to current_user';
  end if;
end;
$role_grant$;
grant usage on schema health_private to health_manual_sleep_api, health_manual_sleep_exec,
  health_profile_delete_api, health_profile_purge_api, health_profile_delete_exec, health_manual_retention_admin;
grant create on schema health_private to health_manual_sleep_exec, health_profile_delete_exec;
grant usage on schema public to health_manual_sleep_exec, health_profile_delete_exec;

-- Constraint validation blocks unconfirmed legacy in-flight deletions.
-- Existing historical tombstones can retain a null confirmation.
alter table health_private.health_profiles
  add column manual_sleep_version bigint not null default 0 check (manual_sleep_version >= 0),
  add column deletion_manual_version bigint,
  add column deletion_request_id uuid,
  add constraint health_profiles_v2_delete_confirmation_check check (
    (lifecycle_state <> 'deleting' and deletion_manual_version is null and deletion_request_id is null)
    or (deletion_manual_version is not null and deletion_request_id is not null
      and deletion_manual_version = manual_sleep_version and lifecycle_state in ('deleting', 'deleted'))
  );

create function health_private.guard_manual_sleep_profile_version()
returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $body$
begin
  if new.manual_sleep_version is distinct from old.manual_sleep_version and (
    current_user <> 'health_manual_sleep_exec' or old.lifecycle_state <> 'active'
    or new.lifecycle_state <> 'active' or new.manual_sleep_version <> old.manual_sleep_version + 1
  ) then
    raise exception 'Invalid manual sleep version change' using errcode = '23514';
  end if;
  if new.lifecycle_state is distinct from old.lifecycle_state
     and current_user <> 'health_profile_delete_exec' then
    raise exception 'The approved profile deletion path is required' using errcode = '42501';
  end if;
  if (new.deletion_manual_version, new.deletion_request_id)
       is distinct from (old.deletion_manual_version, old.deletion_request_id)
     and (current_user <> 'health_profile_delete_exec'
       or old.lifecycle_state <> 'active' or new.lifecycle_state <> 'deleting') then
    raise exception 'Profile deletion confirmation is immutable' using errcode = '23514';
  end if;
  return new;
end;
$body$;
revoke all on function health_private.guard_manual_sleep_profile_version()
  from public, anon, authenticated, authenticator, service_role,
    health_manual_sleep_api, health_profile_delete_api, health_profile_purge_api;
create trigger health_profiles_manual_sleep_version_guard
  before update of manual_sleep_version, deletion_manual_version, deletion_request_id, lifecycle_state
  on health_private.health_profiles for each row execute function health_private.guard_manual_sleep_profile_version();

create table health_private.manual_sleep_entries (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  wake_date date not null check (wake_date between date '0001-01-01' and date '9999-12-31'),
  report_timezone text not null check (char_length(report_timezone) between 1 and 64),
  start_ns numeric(30,0) not null,
  end_ns numeric(30,0) not null,
  asleep_ns numeric(30,0),
  rem_ns numeric(30,0),
  deep_ns numeric(30,0),
  core_ns numeric(30,0),
  revision integer not null default 1 check (revision >= 1),
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  deleted_at timestamptz,
  unique (account_user_id, profile_id, id),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id) on delete restrict,
  check (
    start_ns >= -62135596800000000000 and start_ns < end_ns
    and end_ns < 253402300800000000000
  ),
  check (
    (asleep_ns is null and rem_ns is null and deep_ns is null and core_ns is null)
    or (asleep_ns is not null and asleep_ns between 0 and end_ns - start_ns
      and coalesce(rem_ns, 0) >= 0 and coalesce(deep_ns, 0) >= 0
      and coalesce(core_ns, 0) >= 0
      and coalesce(rem_ns, 0) + coalesce(deep_ns, 0) + coalesce(core_ns, 0) <= asleep_ns)
  ),
  check (updated_at >= created_at),
  check (deleted_at is null or (revision > 1 and deleted_at = updated_at))
);

create index manual_sleep_entries_live_history_idx
  on health_private.manual_sleep_entries
    (account_user_id, profile_id, wake_date desc, start_ns desc, id desc)
  where deleted_at is null;

create table health_private.manual_sleep_requests (
  account_user_id uuid not null,
  profile_id uuid not null,
  request_id uuid not null,
  request_hash bytea not null check (octet_length(request_hash) = 32),
  entry_id uuid not null,
  entry_revision integer not null check (entry_revision >= 1),
  is_deleted boolean not null,
  expires_at timestamptz not null check (isfinite(expires_at)),
  created_at timestamptz not null default statement_timestamp(),
  primary key (account_user_id, profile_id, request_id),
  foreign key (account_user_id, profile_id, entry_id)
    references health_private.manual_sleep_entries (account_user_id, profile_id, id) on delete restrict
);
create index manual_sleep_requests_entry_idx
  on health_private.manual_sleep_requests (account_user_id, profile_id, entry_id);
create index manual_sleep_requests_expiry_idx
  on health_private.manual_sleep_requests (account_user_id, profile_id, expires_at);

alter table health_private.manual_sleep_entries enable row level security;
alter table health_private.manual_sleep_entries force row level security;
alter table health_private.manual_sleep_requests enable row level security;
alter table health_private.manual_sleep_requests force row level security;
revoke all on table health_private.manual_sleep_entries, health_private.manual_sleep_requests
  from public, anon, authenticated, authenticator, service_role,
    health_manual_sleep_api, health_profile_delete_api, health_profile_purge_api;

-- The trusted server binds these settings from a verified Auth session and the
-- captured path profile on the same transaction and connection as the call.
-- GUCs are not proof of identity for an untrusted SQL client. Hosted Supabase
-- custom roles need not be given access to the managed auth schema.
create function health_private.manual_sleep_context_matches(p_account uuid, p_profile uuid)
returns boolean language sql stable security invoker set search_path = ''
as $body$
  select coalesce(
    p_account::text = current_setting('health.manual_sleep_account_id', true)
    and p_profile::text = current_setting('health.manual_sleep_profile_id', true),
    false
  )
$body$;
revoke all on function health_private.manual_sleep_context_matches(uuid, uuid)
  from public, anon, authenticated, authenticator, service_role,
    health_manual_sleep_api, health_profile_delete_api, health_profile_purge_api;
grant execute on function health_private.manual_sleep_context_matches(uuid, uuid)
  to health_manual_sleep_exec, health_profile_delete_exec;

grant select (user_id), update (created_at) on public.authorized_users to health_manual_sleep_exec;
grant select (account_user_id, profile_id, lifecycle_state, report_timezone, manual_sleep_version),
  update (manual_sleep_version)
  on health_private.health_profiles to health_manual_sleep_exec;

create policy manual_sleep_allowed_account on public.authorized_users
  for select to health_manual_sleep_exec
  using (user_id::text = current_setting('health.manual_sleep_account_id', true));
-- Row locks need an UPDATE privilege and UPDATE USING. False WITH CHECK blocks DML.
create policy manual_sleep_lock_account on public.authorized_users
  for update to health_manual_sleep_exec
  using (user_id::text = current_setting('health.manual_sleep_account_id', true))
  with check (false);
create policy manual_sleep_active_profile on health_private.health_profiles
  for select to health_manual_sleep_exec
  using (lifecycle_state = 'active'
    and health_private.manual_sleep_context_matches(account_user_id, profile_id)
    and exists (
      select 1 from public.authorized_users a where a.user_id = health_profiles.account_user_id
    ));
create policy manual_sleep_change_version on health_private.health_profiles
  for update to health_manual_sleep_exec
  using (lifecycle_state = 'active'
    and health_private.manual_sleep_context_matches(account_user_id, profile_id))
  with check (lifecycle_state = 'active'
    and health_private.manual_sleep_context_matches(account_user_id, profile_id));

create function health_private.manual_sleep_active_scope(p_account uuid, p_profile uuid)
returns boolean language sql stable security invoker set search_path = ''
as $body$
  select health_private.manual_sleep_context_matches(p_account, p_profile) and exists (
    select 1 from health_private.health_profiles p
    where p.account_user_id = p_account and p.profile_id = p_profile and p.lifecycle_state = 'active'
  )
$body$;
revoke all on function health_private.manual_sleep_active_scope(uuid, uuid)
  from public, anon, authenticated, authenticator, service_role,
    health_manual_sleep_api, health_profile_delete_api, health_profile_purge_api;
grant execute on function health_private.manual_sleep_active_scope(uuid, uuid)
  to health_manual_sleep_exec;

grant select on table health_private.manual_sleep_entries to health_manual_sleep_exec;
grant insert (account_user_id, profile_id, wake_date, report_timezone,
  start_ns, end_ns, asleep_ns, rem_ns, deep_ns, core_ns)
  on health_private.manual_sleep_entries to health_manual_sleep_exec;
grant update (wake_date, report_timezone, start_ns, end_ns, asleep_ns,
  rem_ns, deep_ns, core_ns, revision, updated_at, deleted_at)
  on health_private.manual_sleep_entries to health_manual_sleep_exec;
grant select (account_user_id, profile_id, request_id, request_hash, entry_id, entry_revision, is_deleted),
  insert (account_user_id, profile_id, request_id, request_hash, entry_id, entry_revision, is_deleted, expires_at)
  on health_private.manual_sleep_requests to health_manual_sleep_exec;
grant insert (account_user_id, profile_id, actor_account_user_id, actor_kind, action,
  result, request_id, resource_kind, resource_ref) on health_private.audit_logs to health_manual_sleep_exec;

-- Internal SELECT also sees tombstones so soft-delete UPDATE RETURNING can work.
-- The backend read function below excludes tombstones and exposes selected columns.
create policy manual_sleep_entries_read on health_private.manual_sleep_entries
  for select to health_manual_sleep_exec
  using (health_private.manual_sleep_active_scope(account_user_id, profile_id));
create policy manual_sleep_entries_create on health_private.manual_sleep_entries
  for insert to health_manual_sleep_exec
  with check (deleted_at is null and revision = 1
    and health_private.manual_sleep_active_scope(account_user_id, profile_id));
create policy manual_sleep_entries_update on health_private.manual_sleep_entries
  for update to health_manual_sleep_exec
  using (deleted_at is null and health_private.manual_sleep_active_scope(account_user_id, profile_id))
  with check (health_private.manual_sleep_active_scope(account_user_id, profile_id));
create policy manual_sleep_requests_read on health_private.manual_sleep_requests
  for select to health_manual_sleep_exec
  using (health_private.manual_sleep_active_scope(account_user_id, profile_id));
create policy manual_sleep_requests_append on health_private.manual_sleep_requests
  for insert to health_manual_sleep_exec
  with check (health_private.manual_sleep_active_scope(account_user_id, profile_id));
create policy manual_sleep_audit_append on health_private.audit_logs
  for insert to health_manual_sleep_exec
  with check (health_private.manual_sleep_active_scope(account_user_id, profile_id)
    and actor_account_user_id = account_user_id and actor_kind = 'shared_session'
    and credential_ref is null and resource_kind = 'manual_sleep_entry' and resource_ref is not null
    and result = 'succeeded' and action in ('manual_sleep_create', 'manual_sleep_edit', 'manual_sleep_delete'));

create function health_private.mutate_manual_sleep_entry(
  p_profile_id uuid, p_request_id uuid, p_issued_at timestamptz,
  p_operation text, p_entry_id uuid, p_expected_revision integer,
  p_start_ns numeric, p_end_ns numeric, p_asleep_ns numeric, p_rem_ns numeric, p_deep_ns numeric, p_core_ns numeric
)
returns table(entry_id uuid, entry_revision integer, is_deleted boolean)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set row_security = on
as $body$
declare
  v_account uuid := nullif(current_setting('health.manual_sleep_account_id', true), '')::uuid;
  v_timezone text;
  v_wake_date date;
  v_value numeric;
  v_hash bytea;
  v_saved_hash bytea;
  v_entry_id uuid;
  v_revision integer;
  v_deleted boolean;
  v_now timestamptz;
  v_expires_at timestamptz;
begin
  if not health_private.manual_sleep_context_matches(v_account, p_profile_id) then
    raise exception 'Manual sleep access denied' using errcode = 'PT403';
  end if;
  -- Fixed lock order. Serialize mutations for this profile and coordinate with
  -- the existing profile deletion path. Lock the allowlist row against removal.
  perform 1 from public.authorized_users a where a.user_id = v_account for key share;
  if not found then raise exception 'Manual sleep access denied' using errcode = 'PT403'; end if;
  select p.report_timezone into v_timezone from health_private.health_profiles p
  where p.account_user_id = v_account and p.profile_id = p_profile_id
    and p.lifecycle_state = 'active'
  for update;
  if not found then raise exception 'Manual sleep access denied' using errcode = 'PT403'; end if;

  -- The backend verifies a server-issued, signed envelope for this exact
  -- account/profile/operation/request ID before passing p_issued_at.
  v_now := clock_timestamp();
  if p_issued_at is null or not isfinite(p_issued_at) or p_issued_at > v_now then
    raise exception 'Invalid manual sleep request issue time' using errcode = 'PT400';
  end if;
  if p_issued_at <= v_now - interval '168 hours' then
    raise exception 'Manual sleep request expired' using errcode = 'PT410';
  end if;
  v_expires_at := p_issued_at + interval '168 hours';

  if p_request_id is null or p_operation is null or p_operation not in ('create', 'edit', 'delete')
     or (p_operation = 'create' and (p_entry_id is not null or p_expected_revision is not null))
     or (p_operation <> 'create' and (p_entry_id is null or p_expected_revision is null or p_expected_revision < 1))
     or (p_operation = 'delete' and coalesce(p_start_ns, p_end_ns, p_asleep_ns, p_rem_ns, p_deep_ns, p_core_ns) is not null)
     or (p_operation <> 'delete' and (p_start_ns is null or p_end_ns is null)) then
    raise exception 'Invalid manual sleep request' using errcode = 'PT400';
  end if;
  foreach v_value in array array[p_start_ns, p_end_ns, p_asleep_ns, p_rem_ns, p_deep_ns, p_core_ns] loop
    if v_value is not null and (v_value::text in ('NaN', 'Infinity', '-Infinity')
       or v_value <> trunc(v_value) or abs(v_value) >= 1e30::numeric) then
      raise exception 'Sleep values must be finite integer nanoseconds' using errcode = 'PT400';
    end if;
  end loop;

  v_hash := sha256(convert_to(jsonb_build_array(
    2, p_profile_id, extract(epoch from p_issued_at), p_operation, p_entry_id, p_expected_revision,
    trunc(p_start_ns), trunc(p_end_ns), trunc(p_asleep_ns), trunc(p_rem_ns), trunc(p_deep_ns), trunc(p_core_ns)
  )::text, 'UTF8'));
  select r.request_hash, r.entry_id, r.entry_revision, r.is_deleted
  into v_saved_hash, v_entry_id, v_revision, v_deleted
  from health_private.manual_sleep_requests r
  where r.account_user_id = v_account and r.profile_id = p_profile_id and r.request_id = p_request_id;
  if found then
    if v_saved_hash is distinct from v_hash then
      raise exception 'Request ID was used with a different payload' using errcode = 'PT409';
    end if;
    return query select v_entry_id, v_revision, v_deleted;
    return;
  end if;

  if p_operation <> 'delete' then
    if p_start_ns < -62135596800000000000 or p_end_ns >= 253402300800000000000
       or p_end_ns <= p_start_ns then
      raise exception 'Invalid manual sleep time window' using errcode = 'PT400';
    end if;
    -- Integer seconds are exact for the supported range. Floor negative
    -- instants before converting so times just before midnight stay on that day.
    v_wake_date := timezone(v_timezone, to_timestamp((
      div(p_end_ns, 1000000000) - case when mod(p_end_ns, 1000000000) < 0 then 1 else 0 end
    )::double precision))::date;
  end if;

  v_now := clock_timestamp();
  if p_operation = 'create' then
    insert into health_private.manual_sleep_entries as e
      (account_user_id, profile_id, wake_date, report_timezone, start_ns, end_ns,
       asleep_ns, rem_ns, deep_ns, core_ns)
    values (v_account, p_profile_id, v_wake_date, v_timezone, p_start_ns, p_end_ns,
      p_asleep_ns, p_rem_ns, p_deep_ns, p_core_ns)
    returning e.id, e.revision into v_entry_id, v_revision;
  elsif p_operation = 'edit' then
    update health_private.manual_sleep_entries e
    set wake_date = v_wake_date, report_timezone = v_timezone, start_ns = p_start_ns,
      end_ns = p_end_ns, asleep_ns = p_asleep_ns, rem_ns = p_rem_ns, deep_ns = p_deep_ns,
      core_ns = p_core_ns, revision = e.revision + 1, updated_at = greatest(e.updated_at, v_now)
    where e.account_user_id = v_account and e.profile_id = p_profile_id and e.id = p_entry_id
      and e.revision = p_expected_revision and e.deleted_at is null
    returning e.id, e.revision into v_entry_id, v_revision;
  else
    update health_private.manual_sleep_entries e
    set revision = e.revision + 1, updated_at = greatest(e.updated_at, v_now),
      deleted_at = greatest(e.updated_at, v_now)
    where e.account_user_id = v_account and e.profile_id = p_profile_id and e.id = p_entry_id
      and e.revision = p_expected_revision and e.deleted_at is null
    returning e.id, e.revision into v_entry_id, v_revision;
  end if;
  if not found then
    if exists (
      select 1 from health_private.manual_sleep_entries e
      where e.account_user_id = v_account and e.profile_id = p_profile_id and e.id = p_entry_id
        and e.deleted_at is null
    ) then raise exception 'Manual sleep revision conflict' using errcode = 'PT409'; end if;
    raise exception 'Manual sleep record unavailable' using errcode = 'PT404';
  end if;

  v_deleted := p_operation = 'delete';
  update health_private.health_profiles p set manual_sleep_version = p.manual_sleep_version + 1
  where p.account_user_id = v_account and p.profile_id = p_profile_id and p.lifecycle_state = 'active';
  if not found then raise exception 'Manual sleep profile unavailable' using errcode = 'PT403'; end if;
  insert into health_private.manual_sleep_requests
    (account_user_id, profile_id, request_id, request_hash, entry_id, entry_revision, is_deleted, expires_at)
  values (v_account, p_profile_id, p_request_id, v_hash, v_entry_id, v_revision, v_deleted, v_expires_at);
  insert into health_private.audit_logs
    (account_user_id, profile_id, actor_account_user_id, actor_kind, action,
     result, request_id, resource_kind, resource_ref)
  values (v_account, p_profile_id, v_account, 'shared_session', 'manual_sleep_' || p_operation,
    'succeeded', p_request_id, 'manual_sleep_entry', v_entry_id);
  return query select v_entry_id, v_revision, v_deleted;
end;
$body$;

create function health_private.get_manual_sleep_entry(p_profile_id uuid, p_entry_id uuid)
returns table(
  id uuid, profile_id uuid, wake_date date, report_timezone text, start_ns text, end_ns text,
  asleep_ns text, rem_ns text, deep_ns text, core_ns text, revision integer, updated_at timestamptz
)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp set row_security = on
as $body$
declare
  v_account uuid := nullif(current_setting('health.manual_sleep_account_id', true), '')::uuid;
begin
  if not health_private.manual_sleep_active_scope(v_account, p_profile_id) then
    raise exception 'Manual sleep access denied' using errcode = 'PT403';
  end if;
  return query
    select e.id, e.profile_id, e.wake_date, e.report_timezone, e.start_ns::text, e.end_ns::text,
      e.asleep_ns::text, e.rem_ns::text, e.deep_ns::text, e.core_ns::text, e.revision, e.updated_at
    from health_private.manual_sleep_entries e
    where e.account_user_id = v_account and e.profile_id = p_profile_id and e.id = p_entry_id
      and e.deleted_at is null;
end;
$body$;

revoke all on function health_private.mutate_manual_sleep_entry(
  uuid, uuid, timestamptz, text, uuid, integer, numeric, numeric, numeric, numeric, numeric, numeric
) from public, anon, authenticated, authenticator, service_role,
  health_profile_delete_api, health_profile_purge_api;
revoke all on function health_private.get_manual_sleep_entry(uuid, uuid)
  from public, anon, authenticated, authenticator, service_role,
    health_profile_delete_api, health_profile_purge_api;
grant execute on function health_private.mutate_manual_sleep_entry(
  uuid, uuid, timestamptz, text, uuid, integer, numeric, numeric, numeric, numeric, numeric, numeric
) to health_manual_sleep_api;
grant execute on function health_private.get_manual_sleep_entry(uuid, uuid)
  to health_manual_sleep_api;
alter function health_private.mutate_manual_sleep_entry(
  uuid, uuid, timestamptz, text, uuid, integer, numeric, numeric, numeric, numeric, numeric, numeric
) owner to health_manual_sleep_exec;
alter function health_private.get_manual_sleep_entry(uuid, uuid) owner to health_manual_sleep_exec;
revoke create on schema health_private from health_manual_sleep_exec;

-- Keep permanent deletion independent of the manual CRUD capability.
grant select (user_id), update (created_at) on public.authorized_users to health_profile_delete_exec;
create policy profile_delete_allowlist_read on public.authorized_users
  for select to health_profile_delete_exec
  using (user_id::text = current_setting('health.manual_sleep_account_id', true));
create policy profile_delete_allowlist_lock on public.authorized_users
  for update to health_profile_delete_exec
  using (user_id::text = current_setting('health.manual_sleep_account_id', true))
  with check (false);
grant select (account_user_id, profile_id, lifecycle_state, data_epoch, uploads_enabled,
  manual_sleep_version, deletion_manual_version, deletion_request_id),
  update (lifecycle_state, data_epoch, uploads_enabled, deletion_manual_version,
    deletion_request_id, deleted_at, display_name, report_timezone)
  on health_private.health_profiles to health_profile_delete_exec;
create policy profile_delete_read_target on health_private.health_profiles
  for select to health_profile_delete_exec
  using (health_private.manual_sleep_context_matches(account_user_id, profile_id));
create policy profile_delete_transition_target on health_private.health_profiles
  for update to health_profile_delete_exec
  using (health_private.manual_sleep_context_matches(account_user_id, profile_id))
  with check (lifecycle_state in ('deleting', 'deleted')
    and health_private.manual_sleep_context_matches(account_user_id, profile_id));

create function health_private.profile_delete_in_state(p_account uuid, p_profile uuid, p_states text[])
returns boolean language sql stable security invoker set search_path = pg_catalog, pg_temp
as $body$
  select health_private.manual_sleep_context_matches(p_account, p_profile) and exists (
    select 1 from health_private.health_profiles p
    where p.account_user_id = p_account and p.profile_id = p_profile
      and p.lifecycle_state = any (p_states)
  )
$body$;
create function health_private.profile_delete_children()
returns text[] language sql immutable security invoker set search_path = pg_catalog, pg_temp
as $body$
  select array['manual_sleep_requests', 'manual_sleep_entries', 'health_samples',
    'sleep_records', 'sync_batches', 'upload_credentials', 'health_devices', 'audit_logs']::text[]
$body$;
revoke all on function health_private.profile_delete_in_state(uuid, uuid, text[]),
  health_private.profile_delete_children()
  from public, anon, authenticated, authenticator, service_role,
    health_manual_sleep_api, health_manual_sleep_exec, health_profile_delete_api, health_profile_purge_api;
grant execute on function health_private.profile_delete_in_state(uuid, uuid, text[]),
  health_private.profile_delete_children() to health_profile_delete_exec;

do $purge_policies$
declare
  child text;
begin
  foreach child in array health_private.profile_delete_children() loop
    execute format('grant select (account_user_id, profile_id), delete on health_private.%I to health_profile_delete_exec', child);
    execute format($policy$
      create policy profile_purge_read on health_private.%I
      for select to health_profile_delete_exec
      using (health_private.profile_delete_in_state(account_user_id, profile_id, array['deleting','deleted']))
    $policy$, child);
    execute format($policy$
      create policy profile_purge_delete on health_private.%I
      for delete to health_profile_delete_exec
      using (health_private.profile_delete_in_state(account_user_id, profile_id, array['deleting']))
    $policy$, child);
  end loop;
end;
$purge_policies$;

grant select (revoked_at, created_at), update (revoked_at)
  on health_private.upload_credentials to health_profile_delete_exec;
create policy profile_delete_read_active_credentials on health_private.upload_credentials
  for select to health_profile_delete_exec
  using (health_private.profile_delete_in_state(account_user_id, profile_id, array['active']));
create policy profile_delete_revoke_credentials on health_private.upload_credentials
  for update to health_profile_delete_exec
  using (revoked_at is null and health_private.profile_delete_in_state(account_user_id, profile_id, array['active']))
  with check (revoked_at is not null and health_private.profile_delete_in_state(account_user_id, profile_id, array['active']));

grant select (action, result, request_id, resource_kind, resource_ref, credential_ref, actor_kind),
  insert (account_user_id, profile_id, actor_account_user_id, actor_kind, action,
    result, request_id, resource_kind) on health_private.audit_logs to health_profile_delete_exec;
create policy profile_delete_audit_append on health_private.audit_logs
  for insert to health_profile_delete_exec
  with check (actor_account_user_id = account_user_id and action = 'profile_delete'
    and resource_kind = 'profile' and resource_ref is null and credential_ref is null
    and ((result = 'started' and actor_kind = 'shared_session'
      and health_private.profile_delete_in_state(account_user_id, profile_id, array['deleting']))
    or (result = 'completed' and actor_kind = 'system'
      and health_private.profile_delete_in_state(account_user_id, profile_id, array['deleted']))));

-- Fail closed for callers using the old private signature. Public read RPCs
-- are untouched. The V2 overload requires both confirmation versions.
create or replace function health_private.begin_profile_delete(
  p_account_user_id uuid, p_profile_id uuid, p_expected_epoch bigint, p_request_id uuid
) returns bigint
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $body$
begin
  raise exception 'Confirm both profile versions using the V2 deletion interface' using errcode = '0A000';
end;
$body$;

create function health_private.begin_profile_delete(
  p_account_user_id uuid, p_profile_id uuid, p_expected_epoch bigint,
  p_expected_manual_version bigint, p_request_id uuid
) returns bigint
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set row_security = on
as $body$
declare
  v_state text;
  v_epoch bigint;
  v_manual_version bigint;
  v_confirmed_manual_version bigint;
  v_request_id uuid;
begin
  if not health_private.manual_sleep_context_matches(p_account_user_id, p_profile_id) then
    raise exception 'Profile deletion denied' using errcode = 'PT403';
  end if;
  if p_expected_epoch is null or p_expected_epoch < 0 or p_expected_manual_version is null
     or p_expected_manual_version < 0 or p_request_id is null then
    raise exception 'Both profile versions and a request ID are required' using errcode = 'PT400';
  end if;
  perform 1 from public.authorized_users a where a.user_id = p_account_user_id for key share;
  if not found then raise exception 'Profile deletion denied' using errcode = 'PT403'; end if;

  select p.lifecycle_state, p.data_epoch, p.manual_sleep_version,
    p.deletion_manual_version, p.deletion_request_id
  into v_state, v_epoch, v_manual_version, v_confirmed_manual_version, v_request_id
  from health_private.health_profiles p
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id for update;
  if not found then raise exception 'Profile deletion denied' using errcode = 'PT403'; end if;
  if v_state <> 'active' then
    if v_request_id = p_request_id and v_epoch - 1 = p_expected_epoch
       and v_manual_version = p_expected_manual_version
       and v_confirmed_manual_version = p_expected_manual_version then
      return v_epoch;
    end if;
    raise exception 'Profile deletion confirmation mismatch' using errcode = 'PT409';
  end if;
  if v_epoch <> p_expected_epoch or v_manual_version <> p_expected_manual_version then
    raise exception 'Profile changed since deletion confirmation' using errcode = 'PT409';
  end if;

  update health_private.upload_credentials c set revoked_at = greatest(clock_timestamp(), c.created_at)
  where c.account_user_id = p_account_user_id and c.profile_id = p_profile_id and c.revoked_at is null;
  update health_private.health_profiles p
  set lifecycle_state = 'deleting', uploads_enabled = false, data_epoch = v_epoch + 1,
    deletion_manual_version = v_manual_version, deletion_request_id = p_request_id
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
  returning p.data_epoch into v_epoch;
  if not found then raise exception 'Profile deletion state did not change' using errcode = 'PT409'; end if;
  insert into health_private.audit_logs
    (account_user_id, profile_id, actor_account_user_id, actor_kind, action, result, request_id, resource_kind)
  values (p_account_user_id, p_profile_id, p_account_user_id, 'shared_session', 'profile_delete',
    'started', p_request_id, 'profile');
  return v_epoch;
end;
$body$;

-- A trusted dispatcher that already knows the target can recover from a lost
-- response after begin committed. It cannot enumerate or create deletion jobs.
create function health_private.get_pending_profile_delete(p_account_user_id uuid, p_profile_id uuid)
returns table(delete_epoch bigint, request_id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp set row_security = on
as $body$
  select p.data_epoch, p.deletion_request_id
  from health_private.health_profiles p
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
    and health_private.manual_sleep_context_matches(p_account_user_id, p_profile_id)
    and p.lifecycle_state = 'deleting' and p.deletion_request_id is not null
    and p.deletion_manual_version = p.manual_sleep_version
$body$;

create or replace function health_private.finish_profile_delete(
  p_account_user_id uuid, p_profile_id uuid, p_delete_epoch bigint, p_request_id uuid
) returns void
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set row_security = on
as $body$
declare
  v_state text;
  v_epoch bigint;
  v_manual_version bigint;
  v_confirmed_manual_version bigint;
  v_request_id uuid;
  v_child text;
  v_has_rows boolean;
begin
  if not health_private.manual_sleep_context_matches(p_account_user_id, p_profile_id) then
    raise exception 'Profile purge denied' using errcode = 'PT403';
  end if;
  -- This private worker may finish a committed deletion after allowlist
  -- revocation. The durable confirmation tuple authorizes only that job.
  select p.lifecycle_state, p.data_epoch, p.manual_sleep_version,
    p.deletion_manual_version, p.deletion_request_id
  into v_state, v_epoch, v_manual_version, v_confirmed_manual_version, v_request_id
  from health_private.health_profiles p
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id for update;
  if not found or v_state not in ('deleting', 'deleted') or p_delete_epoch is null
     or p_request_id is null or v_epoch <> p_delete_epoch
     or v_request_id is distinct from p_request_id
     or v_confirmed_manual_version is distinct from v_manual_version then
    raise exception 'Confirmed V2 deletion target unavailable' using errcode = 'PT409';
  end if;
  if v_state = 'deleting' then
    -- Constant, dependency-ordered identifiers; target values are parameters.
    foreach v_child in array health_private.profile_delete_children() loop
      execute format('delete from health_private.%I where account_user_id = $1 and profile_id = $2', v_child)
        using p_account_user_id, p_profile_id;
    end loop;
  end if;
  foreach v_child in array health_private.profile_delete_children() loop
    if v_child = 'audit_logs' then
      select exists (
        select 1 from health_private.audit_logs a
        where a.account_user_id = p_account_user_id and a.profile_id = p_profile_id
          and (v_state = 'deleting' or not (a.action = 'profile_delete' and a.result = 'completed'
            and a.request_id = p_request_id and a.resource_kind = 'profile' and a.actor_kind = 'system'
            and a.resource_ref is null and a.credential_ref is null))
      ) into v_has_rows;
    else
      execute format('select exists (select 1 from health_private.%I where account_user_id = $1 and profile_id = $2)', v_child)
        into v_has_rows using p_account_user_id, p_profile_id;
    end if;
    if v_has_rows then
      raise exception 'Profile purge has residual scoped data' using errcode = 'PT409';
    end if;
  end loop;
  if v_state = 'deleted' then return; end if;

  update health_private.health_profiles p
  set lifecycle_state = 'deleted', deleted_at = clock_timestamp(), display_name = null, report_timezone = 'UTC'
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
    and p.lifecycle_state = 'deleting' and p.data_epoch = p_delete_epoch
    and p.manual_sleep_version = v_confirmed_manual_version and p.deletion_request_id = p_request_id;
  if not found then raise exception 'Profile purge state did not change' using errcode = 'PT409'; end if;
  insert into health_private.audit_logs
    (account_user_id, profile_id, actor_account_user_id, actor_kind, action, result, request_id, resource_kind)
  values (p_account_user_id, p_profile_id, p_account_user_id, 'system', 'profile_delete',
    'completed', p_request_id, 'profile');
end;
$body$;

-- No retention values or schedule are installed in the review draft.
create table health_private.manual_sleep_retention_policy (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  soft_delete_min_age_hours integer not null check (soft_delete_min_age_hours > 0)
);
alter table health_private.manual_sleep_retention_policy enable row level security;
alter table health_private.manual_sleep_retention_policy force row level security;
revoke all on table health_private.manual_sleep_retention_policy
  from public, anon, authenticated, authenticator, service_role,
    health_manual_sleep_api, health_manual_sleep_exec, health_profile_delete_api, health_profile_purge_api;
grant select (singleton, enabled, soft_delete_min_age_hours)
  on health_private.manual_sleep_retention_policy to health_profile_delete_exec;
create policy manual_retention_policy_read on health_private.manual_sleep_retention_policy
  for select to health_profile_delete_exec using (singleton);
grant select (singleton, enabled, soft_delete_min_age_hours),
  insert (enabled, soft_delete_min_age_hours), update (enabled, soft_delete_min_age_hours)
  on health_private.manual_sleep_retention_policy to health_manual_retention_admin;
create policy manual_retention_admin_read on health_private.manual_sleep_retention_policy
  for select to health_manual_retention_admin using (singleton);
create policy manual_retention_admin_insert on health_private.manual_sleep_retention_policy
  for insert to health_manual_retention_admin with check (singleton);
create policy manual_retention_admin_update on health_private.manual_sleep_retention_policy
  for update to health_manual_retention_admin using (singleton) with check (singleton);
-- The policy administrator and the worker login require separate approvals.

grant select (id, deleted_at) on health_private.manual_sleep_entries to health_profile_delete_exec;
grant select (entry_id, expires_at) on health_private.manual_sleep_requests to health_profile_delete_exec;
create policy manual_retention_read_entries on health_private.manual_sleep_entries
  for select to health_profile_delete_exec
  using (deleted_at is not null
    and health_private.profile_delete_in_state(account_user_id, profile_id, array['active']));
create policy manual_retention_delete_entries on health_private.manual_sleep_entries
  for delete to health_profile_delete_exec
  using (deleted_at is not null
    and health_private.profile_delete_in_state(account_user_id, profile_id, array['active']));
create policy manual_retention_read_receipts on health_private.manual_sleep_requests
  for select to health_profile_delete_exec
  using (health_private.profile_delete_in_state(account_user_id, profile_id, array['active']));
create policy manual_retention_delete_expired_receipts on health_private.manual_sleep_requests
  for delete to health_profile_delete_exec
  using (expires_at <= statement_timestamp()
    and health_private.profile_delete_in_state(account_user_id, profile_id, array['active']));

create function health_private.purge_expired_manual_sleep_data(p_account_user_id uuid, p_profile_id uuid)
returns table(expired_receipts bigint, removed_entries bigint)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set row_security = on
as $body$
declare
  v_min_age_hours integer;
  v_now timestamptz := statement_timestamp();
  v_receipts bigint;
  v_entries bigint;
begin
  if not health_private.manual_sleep_context_matches(p_account_user_id, p_profile_id) then
    raise exception 'Retention maintenance denied' using errcode = 'PT403';
  end if;
  select r.soft_delete_min_age_hours into v_min_age_hours
  from health_private.manual_sleep_retention_policy r where r.singleton and r.enabled;
  if not found then raise exception 'Retention policy is not approved' using errcode = 'PT403'; end if;
  perform 1 from health_private.health_profiles p
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
    and p.lifecycle_state = 'active' for update;
  if not found then raise exception 'Retention profile unavailable' using errcode = 'PT403'; end if;

  delete from health_private.manual_sleep_requests r
  where r.account_user_id = p_account_user_id and r.profile_id = p_profile_id and r.expires_at <= v_now;
  get diagnostics v_receipts = row_count;
  delete from health_private.manual_sleep_entries e
  where e.account_user_id = p_account_user_id and e.profile_id = p_profile_id
    and e.deleted_at <= v_now - make_interval(hours => v_min_age_hours)
    and not exists (
      select 1 from health_private.manual_sleep_requests r
      where r.account_user_id = e.account_user_id and r.profile_id = e.profile_id and r.entry_id = e.id
    );
  get diagnostics v_entries = row_count;
  return query select v_receipts, v_entries;
end;
$body$;

revoke all on function health_private.begin_profile_delete(uuid,uuid,bigint,uuid),
  health_private.begin_profile_delete(uuid,uuid,bigint,bigint,uuid),
  health_private.get_pending_profile_delete(uuid,uuid),
  health_private.finish_profile_delete(uuid,uuid,bigint,uuid),
  health_private.purge_expired_manual_sleep_data(uuid,uuid)
  from public, anon, authenticated, authenticator, service_role, health_manual_sleep_api,
    health_manual_sleep_exec, health_profile_delete_api, health_profile_purge_api;
grant execute on function health_private.begin_profile_delete(uuid,uuid,bigint,bigint,uuid)
  to health_profile_delete_api;
grant execute on function health_private.get_pending_profile_delete(uuid,uuid),
  health_private.finish_profile_delete(uuid,uuid,bigint,uuid),
  health_private.purge_expired_manual_sleep_data(uuid,uuid) to health_profile_purge_api;
alter function health_private.begin_profile_delete(uuid,uuid,bigint,bigint,uuid) owner to health_profile_delete_exec;
alter function health_private.get_pending_profile_delete(uuid,uuid) owner to health_profile_delete_exec;
alter function health_private.finish_profile_delete(uuid,uuid,bigint,uuid) owner to health_profile_delete_exec;
alter function health_private.purge_expired_manual_sleep_data(uuid,uuid) owner to health_profile_delete_exec;
revoke create on schema health_private from health_profile_delete_exec;

do $verify_acl$
declare
  endpoint regprocedure;
  role_name text;
  expected_owner name;
  expected_caller name;
begin
  foreach role_name in array array['anon', 'authenticated', 'authenticator', 'service_role',
    'health_manual_sleep_api', 'health_profile_delete_api', 'health_profile_purge_api', 'health_manual_retention_admin'] loop
    if pg_has_role(role_name, 'health_manual_sleep_exec', 'MEMBER')
       or pg_has_role(role_name, 'health_profile_delete_exec', 'MEMBER') then
      raise exception 'Unexpected membership in the manual sleep execution role: %', role_name;
    end if;
    if has_any_column_privilege(role_name, 'health_private.manual_sleep_entries', 'SELECT,INSERT,UPDATE,REFERENCES')
       or has_table_privilege(role_name, 'health_private.manual_sleep_entries', 'DELETE,TRUNCATE,TRIGGER')
       or has_any_column_privilege(role_name, 'health_private.manual_sleep_requests', 'SELECT,INSERT,UPDATE,REFERENCES')
       or has_table_privilege(role_name, 'health_private.manual_sleep_requests', 'DELETE,TRUNCATE,TRIGGER') then
      raise exception 'Unexpected table access for manual sleep caller: %', role_name;
    end if;
  end loop;
  if exists (
    select 1 from pg_roles
    where rolname in ('health_manual_sleep_exec', 'health_profile_delete_exec')
      and (rolsuper or rolbypassrls or rolcanlogin or rolcreaterole)
  ) or exists (
    select 1 from pg_class where relnamespace = 'health_private'::regnamespace
      and relkind in ('r', 'p')
      and pg_get_userbyid(relowner) in ('health_manual_sleep_exec', 'health_profile_delete_exec')
  ) then
    raise exception 'A private function owner can bypass health table restrictions';
  end if;

  for endpoint, expected_owner, expected_caller in
    select * from (values
      ('health_private.get_manual_sleep_entry(uuid,uuid)'::regprocedure,
        'health_manual_sleep_exec'::name, 'health_manual_sleep_api'::name),
      ('health_private.mutate_manual_sleep_entry(uuid,uuid,timestamptz,text,uuid,integer,numeric,numeric,numeric,numeric,numeric,numeric)'::regprocedure,
        'health_manual_sleep_exec'::name, 'health_manual_sleep_api'::name),
      ('health_private.begin_profile_delete(uuid,uuid,bigint,bigint,uuid)'::regprocedure,
        'health_profile_delete_exec'::name, 'health_profile_delete_api'::name),
      ('health_private.get_pending_profile_delete(uuid,uuid)'::regprocedure,
        'health_profile_delete_exec'::name, 'health_profile_purge_api'::name),
      ('health_private.finish_profile_delete(uuid,uuid,bigint,uuid)'::regprocedure,
        'health_profile_delete_exec'::name, 'health_profile_purge_api'::name),
      ('health_private.purge_expired_manual_sleep_data(uuid,uuid)'::regprocedure,
        'health_profile_delete_exec'::name, 'health_profile_purge_api'::name)
    ) as functions(signature, owner_name, caller_name)
  loop
    if not has_function_privilege(expected_caller, endpoint, 'EXECUTE')
       or not exists (
         select 1 from pg_proc p where p.oid = endpoint
           and p.prosecdef and pg_get_userbyid(p.proowner) = expected_owner
           and p.proconfig @> array['row_security=on']
           and not exists (
             select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
               and (a.grantee <> (expected_caller::text::regrole)::oid or a.is_grantable)
           )
       )
       or exists (
         select 1 from unnest(array['anon', 'authenticated', 'authenticator', 'service_role',
           'health_manual_sleep_api', 'health_profile_delete_api', 'health_profile_purge_api',
           'health_manual_retention_admin']) as roles(name)
         where roles.name <> expected_caller::text
           and (has_function_privilege(roles.name, endpoint, 'EXECUTE')
             or pg_has_role(roles.name, expected_caller, 'MEMBER'))
       ) then
      raise exception 'Unexpected execution grants on %', endpoint;
    end if;
  end loop;
end;
$verify_acl$;

commit;

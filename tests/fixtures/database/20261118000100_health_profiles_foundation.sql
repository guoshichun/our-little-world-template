-- Review only. Intended for an empty local test database.
-- This note is for readers, not a database-side guard.
-- Prerequisite: standalone health-test bootstrap 20261118000000 or the original full-app baseline.
begin;
set local search_path = pg_catalog;

do $preflight$
declare
  allowlist oid := to_regclass('public.authorized_users');
  user_column smallint;
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'Health foundation requires PostgreSQL 15 or later';
  end if;
  if to_regclass('auth.users') is null
     or to_regprocedure('auth.uid()') is null
     or allowlist is null then
    raise exception 'Supabase Auth or authorized_users is missing. Review the standalone bootstrap for an empty test target';
  end if;
  if not exists (
    select 1 from pg_class
    where oid = allowlist and relkind = 'r' and relrowsecurity and relforcerowsecurity
  ) then
    raise exception 'authorized_users must be an ordinary table with enabled and forced RLS';
  end if;
  lock table public.authorized_users in access share mode;

  select attnum into user_column from pg_attribute
  where attrelid = allowlist and attname = 'user_id' and attnum > 0 and not attisdropped
    and atttypid = 'uuid'::regtype and attnotnull and not atthasdef
    and attidentity = '' and attgenerated = '';
  if user_column is null
     or (select count(*) from pg_attribute where attrelid = allowlist and attnum > 0 and not attisdropped) <> 2
     or not exists (
       select 1 from pg_attribute a
       join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = allowlist and a.attname = 'created_at' and a.attnum > 0 and not a.attisdropped
         and a.atttypid = 'timestamptz'::regtype and a.attnotnull
         and a.attidentity = '' and a.attgenerated = '' and pg_get_expr(d.adbin, d.adrelid) = 'now()'
     ) then
    raise exception 'authorized_users columns do not match the existing migration contract';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = allowlist and contype = 'p' and conkey = array[user_column]
      and convalidated and not condeferrable
  ) or not exists (
    select 1 from pg_constraint con
    join pg_attribute a on a.attrelid = con.confrelid and con.confkey = array[a.attnum]
    where con.conrelid = allowlist and con.contype = 'f' and con.conkey = array[user_column]
      and con.confrelid = 'auth.users'::regclass and a.attname = 'id'
      and con.confdeltype = 'c' and con.convalidated and not condeferrable
  ) then
    raise exception 'authorized_users requires the user_id primary key and Auth user cascade foreign key';
  end if;

  if not has_table_privilege('authenticated', allowlist, 'SELECT')
     or has_table_privilege('authenticated', allowlist, 'SELECT WITH GRANT OPTION')
     or has_any_column_privilege('authenticated', allowlist, 'INSERT,UPDATE,REFERENCES')
     or has_table_privilege('authenticated', allowlist, 'DELETE,TRUNCATE,TRIGGER')
     or has_any_column_privilege('anon', allowlist, 'SELECT,INSERT,UPDATE,REFERENCES')
     or has_table_privilege('anon', allowlist, 'DELETE,TRUNCATE,TRIGGER') then
    raise exception 'authorized_users has unexpected client privileges';
  end if;

  -- pg_policies can render a harmless uid output alias in the scalar subquery.
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'authorized_users') <> 1
     or not exists (
       select 1 from pg_policies
       where schemaname = 'public' and tablename = 'authorized_users'
         and policyname = 'olw_authorized_self' and cmd = 'SELECT'
         and roles = array['authenticated']::name[] and with_check is null
         and lower(regexp_replace(regexp_replace(qual, '[[:space:]]+as[[:space:]]+uid', '', 'gi'),
           '[[:space:]()]', '', 'g')) = 'user_id=selectauth.uid'
     ) then
    raise exception 'authorized_users must expose only its existing own-row SELECT policy';
  end if;
end;
$preflight$;

-- Deliberately fail on name collisions. Never adopt or replace an existing schema.
create schema health_private;
revoke all on schema health_private from public, anon, authenticated, service_role;

create table health_private.health_profiles (
  profile_id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null references auth.users(id) on delete restrict,
  slot text not null check (slot in ('partner_a', 'partner_b')),
  display_name text,
  report_timezone text not null,
  lifecycle_state text not null default 'active'
    check (lifecycle_state in ('active', 'deleting', 'deleted')),
  uploads_enabled boolean not null default false,
  data_epoch bigint not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  unique (account_user_id, profile_id),
  check (display_name is null or char_length(btrim(display_name)) between 1 and 80),
  check (char_length(report_timezone) between 1 and 64),
  check (lifecycle_state = 'active' or not uploads_enabled),
  check ((lifecycle_state = 'deleted') = (deleted_at is not null)),
  check (lifecycle_state <> 'deleted' or (display_name is null and report_timezone = 'UTC'))
);

create unique index health_profiles_live_slot_key
  on health_private.health_profiles (account_user_id, slot)
  where lifecycle_state in ('active', 'deleting');

create table health_private.health_devices (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  kind text not null check (kind in ('exporter', 'source')),
  installation_key text,
  source_key text,
  display_name text,
  source_name text,
  bundle_id text,
  source_version text,
  device_info jsonb,
  provenance text not null,
  retired_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (account_user_id, profile_id, id),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id),
  check (installation_key is null or (kind = 'exporter' and char_length(installation_key) between 1 and 256)),
  check (source_key is null or (kind = 'source' and char_length(source_key) between 1 and 256)),
  check (char_length(display_name) <= 80 and char_length(source_name) <= 256
    and char_length(bundle_id) <= 256 and char_length(source_version) <= 128),
  check (char_length(btrim(provenance)) between 1 and 64),
  check (device_info is null or (jsonb_typeof(device_info) = 'object' and octet_length(device_info::text) <= 4096))
);

create unique index health_devices_installation_key
  on health_private.health_devices (account_user_id, profile_id, installation_key)
  where kind = 'exporter' and installation_key is not null and retired_at is null;
create unique index health_devices_source_key
  on health_private.health_devices (account_user_id, profile_id, source_key)
  where kind = 'source' and source_key is not null and retired_at is null;

create table health_private.upload_credentials (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  uploader_device_id uuid not null,
  secret_hash bytea not null unique,
  label text,
  scopes text[] not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz,
  issued_data_epoch bigint not null check (issued_data_epoch >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (account_user_id, profile_id, id),
  unique (account_user_id, profile_id, uploader_device_id, id),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id),
  foreign key (account_user_id, profile_id, uploader_device_id)
    references health_private.health_devices (account_user_id, profile_id, id),
  check (octet_length(secret_hash) = 32),
  check (label is null or char_length(label) <= 80),
  check (cardinality(scopes) between 1 and 8 and array_ndims(scopes) = 1
    and array_position(scopes, null) is null and octet_length(scopes::text) <= 512),
  check (isfinite(expires_at) and expires_at > created_at),
  check (revoked_at is null or (isfinite(revoked_at) and revoked_at >= created_at)),
  check (last_used_at is null or (isfinite(last_used_at) and last_used_at >= created_at))
);

create index upload_credentials_profile_expiry_idx
  on health_private.upload_credentials (account_user_id, profile_id, expires_at);

create table health_private.sync_batches (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  uploader_device_id uuid,
  credential_id uuid,
  client_batch_id uuid not null,
  payload_sha256 bytea not null,
  mode text not null,
  window_start_ns numeric(30,0),
  window_end_ns numeric(30,0),
  sequence bigint check (sequence >= 0),
  coverage_status text not null,
  status text not null,
  counts jsonb not null default '{}'::jsonb,
  client_sent_at_raw text,
  received_at timestamptz,
  committed_at timestamptz,
  error_code text,
  input_epoch bigint not null check (input_epoch >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (account_user_id, profile_id, id),
  unique (account_user_id, profile_id, client_batch_id),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id),
  foreign key (account_user_id, profile_id, uploader_device_id)
    references health_private.health_devices (account_user_id, profile_id, id),
  -- Optional manual batches can omit a credential. A credential-bearing batch
  -- must match the very same exporter, even if two devices share a profile.
  foreign key (account_user_id, profile_id, uploader_device_id, credential_id)
    references health_private.upload_credentials (account_user_id, profile_id, uploader_device_id, id),
  check (credential_id is null or uploader_device_id is not null),
  check (octet_length(payload_sha256) = 32),
  check (char_length(btrim(mode)) between 1 and 64
    and char_length(btrim(coverage_status)) between 1 and 64
    and char_length(btrim(status)) between 1 and 64),
  check (error_code is null or char_length(error_code) <= 128),
  check (client_sent_at_raw is null or char_length(client_sent_at_raw) <= 64),
  check (jsonb_typeof(counts) = 'object' and octet_length(counts::text) <= 2048),
  check ((window_start_ns is null) = (window_end_ns is null)),
  check (window_start_ns is null or (window_start_ns <> 'NaN'::numeric
    and window_end_ns <> 'NaN'::numeric and window_end_ns > window_start_ns)),
  check (committed_at is null or (received_at is not null and committed_at >= received_at))
);

create index sync_batches_profile_received_idx
  on health_private.sync_batches (account_user_id, profile_id, received_at desc, id);
create index sync_batches_uploader_credential_idx
  on health_private.sync_batches (account_user_id, profile_id, uploader_device_id, credential_id);

create table health_private.health_samples (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  source_device_id uuid,
  first_batch_id uuid,
  sample_id_raw text,
  identity_key text not null,
  revision integer not null check (revision >= 1),
  supersedes_id uuid,
  start_at_raw text not null,
  end_at_raw text not null,
  start_ns numeric(30,0) not null,
  end_ns numeric(30,0) not null,
  timezone_raw text,
  timezone_origin text not null,
  stage_raw text,
  stage_normalized text not null check (stage_normalized in ('awake', 'core', 'deep', 'rem', 'inBed', 'unknown')),
  origin_kind text not null,
  record_state text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (account_user_id, profile_id, id),
  unique (account_user_id, profile_id, identity_key, revision),
  unique (account_user_id, profile_id, identity_key, id),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id),
  foreign key (account_user_id, profile_id, source_device_id)
    references health_private.health_devices (account_user_id, profile_id, id),
  foreign key (account_user_id, profile_id, first_batch_id)
    references health_private.sync_batches (account_user_id, profile_id, id),
  foreign key (account_user_id, profile_id, identity_key, supersedes_id)
    references health_private.health_samples (account_user_id, profile_id, identity_key, id),
  check ((revision = 1) = (supersedes_id is null)),
  check (supersedes_id is distinct from id),
  check (char_length(btrim(identity_key)) between 1 and 256),
  check (sample_id_raw is null or char_length(btrim(sample_id_raw)) between 1 and 256),
  check (char_length(start_at_raw) between 20 and 64 and char_length(end_at_raw) between 20 and 64),
  check (start_ns <> 'NaN'::numeric and end_ns <> 'NaN'::numeric and end_ns > start_ns),
  check (timezone_raw is null or char_length(timezone_raw) between 1 and 128),
  check (stage_raw is null or char_length(stage_raw) <= 128),
  check (stage_raw is not null or stage_normalized = 'unknown'),
  check (char_length(btrim(timezone_origin)) between 1 and 64
    and char_length(btrim(origin_kind)) between 1 and 64
    and char_length(btrim(record_state)) between 1 and 64)
);

create unique index health_samples_active_identity_key
  on health_private.health_samples (account_user_id, profile_id, identity_key) where record_state = 'active';
create index health_samples_profile_start_idx
  on health_private.health_samples (account_user_id, profile_id, start_ns, id);
create index health_samples_profile_end_idx
  on health_private.health_samples (account_user_id, profile_id, end_ns, id);
create index health_samples_source_idx
  on health_private.health_samples (account_user_id, profile_id, source_device_id);
create index health_samples_batch_idx
  on health_private.health_samples (account_user_id, profile_id, first_batch_id);
create index health_samples_previous_idx
  on health_private.health_samples (account_user_id, profile_id, identity_key, supersedes_id);

-- Validate the existing model's serialized totals without converting to JS numbers.
create function health_private.valid_totals(p_totals jsonb, p_rem_status text)
returns boolean
language plpgsql immutable security invoker set search_path = ''
as $body$
declare
  field text;
  value jsonb;
  keys constant text[] := array['core', 'deep', 'rem', 'awake', 'unknown', 'conflict', 'unrecorded', 'inBed', 'asleep'];
begin
  if jsonb_typeof(p_totals) is distinct from 'object' then return false; end if;
  if not (p_totals ?& keys) or p_totals - keys <> '{}'::jsonb then return false; end if;
  foreach field in array keys loop
    value := p_totals -> field;
    if value <> 'null'::jsonb
       and (jsonb_typeof(value) <> 'string' or (p_totals ->> field) !~ '^(0|[1-9][0-9]{0,29})$') then
      return false;
    end if;
  end loop;
  return case p_rem_status
    when 'missing' then p_totals -> 'rem' = 'null'::jsonb
    when 'partial' then coalesce((p_totals ->> 'rem') ~ '^[1-9][0-9]{0,29}$', false)
    when 'complete' then p_totals -> 'rem' <> 'null'::jsonb
    else false
  end;
end;
$body$;

create table health_private.sleep_records (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  record_key text not null,
  start_ns numeric(30,0) not null,
  end_ns numeric(30,0) not null,
  wake_date date not null check (isfinite(wake_date)),
  report_timezone text not null,
  model_version text not null,
  input_epoch bigint not null check (input_epoch >= 0),
  totals_ns jsonb not null,
  rem_status text not null check (rem_status in ('complete', 'partial', 'missing')),
  quality_flags text[] not null default '{}'::text[],
  is_current boolean not null default false,
  computed_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (account_user_id, profile_id, id),
  unique (account_user_id, profile_id, report_timezone, record_key, model_version, input_epoch),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id),
  check (start_ns <> 'NaN'::numeric and end_ns <> 'NaN'::numeric and end_ns > start_ns),
  check (char_length(btrim(record_key)) between 1 and 256
    and char_length(report_timezone) between 1 and 64 and char_length(btrim(model_version)) between 1 and 128),
  check (health_private.valid_totals(totals_ns, rem_status)),
  check (cardinality(quality_flags) <= 32 and coalesce(array_ndims(quality_flags), 1) = 1
    and array_position(quality_flags, null) is null and octet_length(quality_flags::text) <= 2048)
);

create index sleep_records_profile_wake_idx
  on health_private.sleep_records (account_user_id, profile_id, report_timezone, model_version, input_epoch, wake_date, id)
  where is_current;

create table health_private.audit_logs (
  id uuid primary key default gen_random_uuid(),
  account_user_id uuid not null,
  profile_id uuid not null,
  actor_account_user_id uuid not null check (actor_account_user_id = account_user_id),
  actor_kind text not null check (actor_kind in ('shared_session', 'upload_credential', 'system')),
  credential_ref uuid,
  action text not null,
  result text not null,
  request_id uuid not null,
  resource_kind text not null,
  resource_ref uuid,
  created_at timestamptz not null default clock_timestamp(),
  unique (account_user_id, profile_id, id),
  foreign key (account_user_id, profile_id)
    references health_private.health_profiles (account_user_id, profile_id),
  check (char_length(action) between 1 and 64 and char_length(result) between 1 and 64
    and char_length(resource_kind) between 1 and 64)
);

create index audit_logs_profile_time_idx
  on health_private.audit_logs (account_user_id, profile_id, created_at desc, id);
create index audit_logs_request_idx on health_private.audit_logs (request_id);

create function health_private.guard_profile()
returns trigger language plpgsql security invoker set search_path = ''
as $body$
begin
  if tg_op = 'INSERT' then
    if new.lifecycle_state <> 'active' or new.uploads_enabled or new.data_epoch <> 0
       or not exists (select 1 from public.authorized_users a where a.user_id = new.account_user_id) then
      raise exception 'New health profiles require an authorized account and disabled uploads' using errcode = '23514';
    end if;
    new.created_at := clock_timestamp();
  else
    if (new.account_user_id, new.profile_id, new.slot, new.created_at)
       is distinct from (old.account_user_id, old.profile_id, old.slot, old.created_at)
       or old.lifecycle_state = 'deleted' or new.data_epoch < old.data_epoch
       or (new.lifecycle_state <> old.lifecycle_state and not (
         (old.lifecycle_state = 'active' and new.lifecycle_state = 'deleting' and new.data_epoch > old.data_epoch)
         or (old.lifecycle_state = 'deleting' and new.lifecycle_state = 'deleted')
       )) then
      raise exception 'Immutable profile identity or invalid lifecycle transition' using errcode = '23514';
    end if;
  end if;
  if not exists (select 1 from pg_timezone_names t where t.name = new.report_timezone) then
    raise exception 'Unknown report timezone' using errcode = '23514';
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$body$;

create trigger health_profiles_guard before insert or update on health_private.health_profiles
  for each row execute function health_private.guard_profile();

-- Every normal write locks the same profile row used by the purge entry point.
-- This guard complements ACLs and FKs. It is not a caller authentication routine.
create function health_private.guard_child_write()
returns trigger language plpgsql security invoker set search_path = ''
as $body$
declare
  current_epoch bigint;
  accepting_uploads boolean;
  reference_kind text;
  previous_revision integer;
begin
  if tg_op = 'UPDATE' and (new.account_user_id, new.profile_id, new.id, new.created_at)
       is distinct from (old.account_user_id, old.profile_id, old.id, old.created_at) then
    raise exception 'Health row identity is immutable' using errcode = '23514';
  end if;

  select p.data_epoch, p.uploads_enabled
    into current_epoch, accepting_uploads
  from health_private.health_profiles p
  where p.account_user_id = new.account_user_id and p.profile_id = new.profile_id
    and p.lifecycle_state = 'active'
  for update;
  if not found then raise exception 'Active health profile required' using errcode = '23514'; end if;
  if not exists (select 1 from public.authorized_users a where a.user_id = new.account_user_id) then
    raise exception 'Health account is not authorized' using errcode = '42501';
  end if;

  if tg_table_name = 'health_devices' then
    if tg_op = 'UPDATE' and (new.kind, new.installation_key, new.source_key, new.source_name,
         new.bundle_id, new.source_version, new.device_info, new.provenance)
       is distinct from (old.kind, old.installation_key, old.source_key, old.source_name,
         old.bundle_id, old.source_version, old.device_info, old.provenance) then
      raise exception 'Device source binding is immutable' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and old.retired_at is not null and new.retired_at is distinct from old.retired_at then
      raise exception 'Retired devices cannot be reactivated' using errcode = '23514';
    end if;
  elsif tg_table_name = 'upload_credentials' then
    if tg_op = 'UPDATE' and (new.uploader_device_id, new.secret_hash, new.scopes, new.expires_at, new.issued_data_epoch)
       is distinct from (old.uploader_device_id, old.secret_hash, old.scopes, old.expires_at, old.issued_data_epoch) then
      raise exception 'Credential bindings and scope are immutable' using errcode = '23514';
    end if;
    if tg_op = 'UPDATE' and old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
      raise exception 'Credential revocation is irreversible' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' and (new.issued_data_epoch <> current_epoch or not exists (
      select 1 from health_private.health_devices d
      where (d.account_user_id, d.profile_id, d.id) = (new.account_user_id, new.profile_id, new.uploader_device_id)
        and d.kind = 'exporter' and d.retired_at is null
    )) then
      raise exception 'Credential requires a current profile and active bound exporter' using errcode = '23514';
    end if;
  elsif tg_table_name = 'sync_batches' then
    if tg_op = 'UPDATE' and (new.client_batch_id, new.uploader_device_id, new.credential_id,
         new.payload_sha256, new.input_epoch, new.mode, new.window_start_ns, new.window_end_ns,
         new.sequence, new.client_sent_at_raw)
       is distinct from (old.client_batch_id, old.uploader_device_id, old.credential_id,
         old.payload_sha256, old.input_epoch, old.mode, old.window_start_ns, old.window_end_ns,
         old.sequence, old.client_sent_at_raw) then
      raise exception 'Sync batch identity and input are immutable' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' and new.input_epoch <> current_epoch then
      raise exception 'Sync batch input epoch is stale' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' or (old.committed_at is null and new.committed_at is not null) then
      if new.uploader_device_id is not null and not exists (
        select 1 from health_private.health_devices d
        where (d.account_user_id, d.profile_id, d.id) = (new.account_user_id, new.profile_id, new.uploader_device_id)
          and d.kind = 'exporter' and d.retired_at is null
      ) then
        raise exception 'Sync batch requires its active bound exporter' using errcode = '23514';
      end if;
      if new.credential_id is not null and (not accepting_uploads or not exists (
        select 1 from health_private.upload_credentials c
        where (c.account_user_id, c.profile_id, c.uploader_device_id, c.id)
            = (new.account_user_id, new.profile_id, new.uploader_device_id, new.credential_id)
          and c.revoked_at is null and c.expires_at > clock_timestamp()
      )) then
        raise exception 'Upload binding is unavailable' using errcode = '23514';
      end if;
    end if;
    if tg_op = 'UPDATE' and old.committed_at is not null
       and new.committed_at is distinct from old.committed_at then
      raise exception 'Batch commit time is immutable' using errcode = '23514';
    end if;
  elsif tg_table_name = 'health_samples' then
    if tg_op = 'UPDATE' and (to_jsonb(new) - array['record_state', 'updated_at'])
       is distinct from (to_jsonb(old) - array['record_state', 'updated_at']) then
      raise exception 'Preserve raw samples and create a separate revision' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' then
      if new.source_device_id is not null then
        select d.kind into reference_kind from health_private.health_devices d
        where (d.account_user_id, d.profile_id, d.id) = (new.account_user_id, new.profile_id, new.source_device_id);
        if reference_kind is distinct from 'source' then
          raise exception 'Sample source must belong to this profile and be a source device' using errcode = '23514';
        end if;
      end if;
      if new.supersedes_id is not null then
        select s.revision into previous_revision from health_private.health_samples s
        where (s.account_user_id, s.profile_id, s.identity_key, s.id)
            = (new.account_user_id, new.profile_id, new.identity_key, new.supersedes_id);
        if previous_revision is distinct from new.revision - 1 then
          raise exception 'Sample revision must follow the previous revision of the same identity' using errcode = '23514';
        end if;
      end if;
    end if;
  elsif tg_table_name = 'sleep_records' then
    if new.is_current and new.input_epoch <> current_epoch then
      raise exception 'Cannot publish a stale sleep record' using errcode = '23514';
    end if;
    if not exists (select 1 from pg_timezone_names t where t.name = new.report_timezone) then
      raise exception 'Unknown report timezone' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'INSERT' then new.created_at := clock_timestamp(); end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$body$;

create trigger health_devices_guard before insert or update on health_private.health_devices
  for each row execute function health_private.guard_child_write();
create trigger upload_credentials_guard before insert or update on health_private.upload_credentials
  for each row execute function health_private.guard_child_write();
create trigger sync_batches_guard before insert or update on health_private.sync_batches
  for each row execute function health_private.guard_child_write();
create trigger health_samples_guard before insert or update on health_private.health_samples
  for each row execute function health_private.guard_child_write();
create trigger sleep_records_guard before insert or update on health_private.sleep_records
  for each row execute function health_private.guard_child_write();

create function health_private.invalidate_sleep_records()
returns trigger language plpgsql security invoker set search_path = ''
as $body$
declare
  affected_account uuid;
  affected_profile uuid;
begin
  if tg_op = 'UPDATE' and new.record_state is not distinct from old.record_state then return null; end if;
  if tg_op = 'DELETE' then
    affected_account := old.account_user_id;
    affected_profile := old.profile_id;
  else
    affected_account := new.account_user_id;
    affected_profile := new.profile_id;
  end if;
  update health_private.health_profiles p set data_epoch = p.data_epoch + 1
  where p.account_user_id = affected_account and p.profile_id = affected_profile
    and p.lifecycle_state = 'active';
  return null;
end;
$body$;

-- AFTER means ON CONFLICT DO NOTHING cannot invalidate summaries on a retry.
create trigger health_samples_invalidate after insert or update or delete on health_private.health_samples
  for each row execute function health_private.invalidate_sleep_records();

-- These are private maintenance routines. This migration does not grant any
-- application role EXECUTE or write privileges, or create a runtime worker role.
create function health_private.begin_profile_delete(
  p_account_user_id uuid, p_profile_id uuid, p_expected_epoch bigint, p_request_id uuid
) returns bigint
language plpgsql security invoker set search_path = ''
as $body$
declare
  target health_private.health_profiles%rowtype;
begin
  if p_account_user_id is null or p_profile_id is null or p_expected_epoch is null or p_request_id is null then
    raise exception 'Explicit target, epoch and request id are required' using errcode = '22023';
  end if;
  select * into target from health_private.health_profiles p
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
  for update;
  if not found then raise exception 'Profile unavailable' using errcode = '22023'; end if;
  if not exists (select 1 from public.authorized_users a where a.user_id = p_account_user_id) then
    raise exception 'Profile unavailable' using errcode = '42501';
  end if;
  if target.lifecycle_state <> 'active' then
    if exists (select 1 from health_private.audit_logs l
      where l.account_user_id = p_account_user_id and l.profile_id = p_profile_id
        and l.request_id = p_request_id and l.action = 'profile_delete'
        and l.result = case when target.lifecycle_state = 'deleted' then 'completed' else 'started' end
    ) then return target.data_epoch; end if;
    raise exception 'Profile unavailable or deletion request mismatch' using errcode = '22023';
  end if;
  if target.data_epoch <> p_expected_epoch then
    raise exception 'Profile changed since deletion confirmation' using errcode = '22023';
  end if;

  update health_private.upload_credentials c set revoked_at = clock_timestamp()
  where c.account_user_id = p_account_user_id and c.profile_id = p_profile_id and c.revoked_at is null;

  update health_private.health_profiles p
  set lifecycle_state = 'deleting', uploads_enabled = false, data_epoch = p.data_epoch + 1
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
  returning p.data_epoch into target.data_epoch;

  insert into health_private.audit_logs
    (account_user_id, profile_id, actor_account_user_id, actor_kind, action, result, request_id, resource_kind)
    values (p_account_user_id, p_profile_id, p_account_user_id, 'shared_session', 'profile_delete', 'started', p_request_id, 'profile');
  return target.data_epoch;
end;
$body$;

create function health_private.finish_profile_delete(
  p_account_user_id uuid, p_profile_id uuid, p_delete_epoch bigint, p_request_id uuid
) returns void
language plpgsql security invoker set search_path = ''
as $body$
declare
  target health_private.health_profiles%rowtype;
begin
  if p_account_user_id is null or p_profile_id is null or p_delete_epoch is null or p_request_id is null then
    raise exception 'Explicit target, deletion epoch and request id are required' using errcode = '22023';
  end if;
  select * into target from health_private.health_profiles p
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id
  for update;
  if not found or target.data_epoch <> p_delete_epoch or target.lifecycle_state = 'active' then
    raise exception 'Confirmed deletion target unavailable' using errcode = '22023';
  end if;
  if not exists (select 1 from health_private.audit_logs l
    where l.account_user_id = p_account_user_id and l.profile_id = p_profile_id
      and l.request_id = p_request_id and l.action = 'profile_delete'
      and l.result = case when target.lifecycle_state = 'deleted' then 'completed' else 'started' end
  ) then raise exception 'Deletion request mismatch' using errcode = '22023'; end if;
  if target.lifecycle_state = 'deleted' then return; end if;

  -- All versions of each sample are removed in one statement. The self-FK
  -- uses NO ACTION so it checks the remaining rows at the end of the statement.
  delete from health_private.health_samples s where s.account_user_id = p_account_user_id and s.profile_id = p_profile_id;
  delete from health_private.sleep_records r where r.account_user_id = p_account_user_id and r.profile_id = p_profile_id;
  delete from health_private.sync_batches b where b.account_user_id = p_account_user_id and b.profile_id = p_profile_id;
  delete from health_private.upload_credentials c where c.account_user_id = p_account_user_id and c.profile_id = p_profile_id;
  delete from health_private.health_devices d where d.account_user_id = p_account_user_id and d.profile_id = p_profile_id;
  delete from health_private.audit_logs l where l.account_user_id = p_account_user_id and l.profile_id = p_profile_id;

  update health_private.health_profiles p
  set lifecycle_state = 'deleted', deleted_at = clock_timestamp(), display_name = null, report_timezone = 'UTC'
  where p.account_user_id = p_account_user_id and p.profile_id = p_profile_id;

  insert into health_private.audit_logs
    (account_user_id, profile_id, actor_account_user_id, actor_kind, action, result, request_id, resource_kind)
    values (p_account_user_id, p_profile_id, p_account_user_id, 'system', 'profile_delete', 'completed', p_request_id, 'profile');
end;
$body$;

-- Explicitly clear privileges added by platform or local default ACLs.
revoke all on all tables in schema health_private from public, anon, authenticated, service_role;
revoke all on all functions in schema health_private from public, anon, authenticated, service_role;
grant usage on schema health_private to authenticated;

-- Read policies are exercised with a real authenticated role in isolation.
-- The schema stays outside the configured Data API exposed schemas.
grant select (profile_id, account_user_id, slot, display_name, report_timezone, lifecycle_state, data_epoch)
  on health_private.health_profiles to authenticated;
grant select (id, account_user_id, profile_id, record_key, start_ns, end_ns, wake_date,
  report_timezone, model_version, input_epoch, totals_ns, rem_status, quality_flags, is_current, computed_at)
  on health_private.sleep_records to authenticated;
grant select (id, account_user_id, profile_id, source_device_id, first_batch_id, sample_id_raw,
  revision, supersedes_id, start_at_raw, end_at_raw, start_ns, end_ns, timezone_raw,
  timezone_origin, stage_raw, stage_normalized, origin_kind, record_state)
  on health_private.health_samples to authenticated;
grant select (id, account_user_id, profile_id, kind, display_name, source_name, bundle_id,
  source_version, provenance, retired_at)
  on health_private.health_devices to authenticated;
grant select (id, account_user_id, profile_id, uploader_device_id, client_batch_id, mode,
  window_start_ns, window_end_ns, coverage_status, status, counts, received_at, committed_at, error_code)
  on health_private.sync_batches to authenticated;
grant select (id, account_user_id, profile_id, uploader_device_id, label, scopes,
  expires_at, revoked_at, last_used_at)
  on health_private.upload_credentials to authenticated;
grant select (id, account_user_id, profile_id, actor_kind, action, result, request_id,
  resource_kind, created_at)
  on health_private.audit_logs to authenticated;

do $rls$
declare
  table_name text;
begin
  foreach table_name in array array[
    'health_profiles', 'health_devices', 'upload_credentials', 'sync_batches',
    'health_samples', 'sleep_records', 'audit_logs'
  ] loop
    execute format('alter table health_private.%I enable row level security', table_name);
    execute format('alter table health_private.%I force row level security', table_name);
  end loop;
end;
$rls$;

create policy health_profiles_account_read on health_private.health_profiles
  for select to authenticated
  using (account_user_id = (select auth.uid())
    and exists (select 1 from public.authorized_users a where a.user_id = (select auth.uid())));

-- Profile RLS applies inside these subqueries. The explicit pair enforces the
-- parent link and lifecycle without a policy dependency back to the child.
do $read_policies$
declare
  table_name text;
begin
  foreach table_name in array array['health_devices', 'upload_credentials', 'sync_batches', 'health_samples'] loop
    execute format($policy$
      create policy health_active_profile_read on health_private.%1$I for select to authenticated
      using (account_user_id = (select auth.uid()) and exists (
        select 1 from health_private.health_profiles p
        where p.account_user_id = %1$I.account_user_id and p.profile_id = %1$I.profile_id
          and p.lifecycle_state = 'active'
      ))
    $policy$, table_name);
  end loop;
end;
$read_policies$;

create policy health_current_sleep_read on health_private.sleep_records
  for select to authenticated
  using (account_user_id = (select auth.uid()) and is_current and exists (
    select 1 from health_private.health_profiles p
    where p.account_user_id = sleep_records.account_user_id and p.profile_id = sleep_records.profile_id
      and p.lifecycle_state = 'active' and p.data_epoch = sleep_records.input_epoch
  ));

create policy health_profile_audit_read on health_private.audit_logs
  for select to authenticated
  using (account_user_id = (select auth.uid()) and exists (
    select 1 from health_private.health_profiles p
    where p.account_user_id = audit_logs.account_user_id and p.profile_id = audit_logs.profile_id
      and (p.lifecycle_state = 'active' or audit_logs.action = 'profile_delete')
  ));

commit;

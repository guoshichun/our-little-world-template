-- Standalone prerequisite for an empty local test database.
-- Apply before 20261118000100_health_profiles_foundation.sql.
-- The full application migration path already creates this table in 20261108000100.
begin;
set local search_path = pg_catalog;

do $guard$
begin
  if current_setting('server_version_num')::integer < 150000
     or to_regclass('auth.users') is null
     or to_regprocedure('auth.uid()') is null then
    raise exception 'Required Supabase Auth foundation (PostgreSQL 15+) is missing';
  end if;
  if to_regclass('public.authorized_users') is not null
     or to_regnamespace('olw_private') is not null
     or to_regnamespace('health_private') is not null then
    raise exception 'Standalone authorized_users bootstrap is only for the empty health test path';
  end if;
end;
$guard$;

-- Column definitions and policy match 20261108000100_private_schema.sql.
create table public.authorized_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.authorized_users enable row level security;
alter table public.authorized_users force row level security;
revoke all on table public.authorized_users from public, anon, authenticated, service_role;
grant select on table public.authorized_users to authenticated;

create policy olw_authorized_self on public.authorized_users for select to authenticated
  using (user_id = (select auth.uid()));

-- Rollback uses this marker to avoid removing the full application baseline.
comment on table public.authorized_users is
  'Standalone health-test authorized_users bootstrap 20261118000000';

-- Account provisioning is a separate, explicit administrator action.
commit;

-- Review before applying to an empty local test database.
-- Prerequisites: authorized_users and 20261118000100_health_profiles_foundation.sql.
begin;

do $guard$
begin
  if to_regclass('public.authorized_users') is null
     or to_regclass('health_private.health_profiles') is null
     or to_regprocedure('auth.uid()') is null then
    raise exception 'Health profiles and the Auth allowlist must be initialized first';
  end if;
end;
$guard$;

create function public.list_health_profiles()
returns table(profile_id uuid, slot text, display_name text, report_timezone text)
language plpgsql stable security invoker set search_path = ''
as $body$
declare
  viewer_id uuid := auth.uid();
begin
  if viewer_id is null or not exists (
    select 1 from public.authorized_users a where a.user_id = viewer_id
  ) then
    raise exception 'Health profile access denied' using errcode = 'PT403';
  end if;

  return query
  select p.profile_id, p.slot, p.display_name, p.report_timezone
  from health_private.health_profiles p
  where p.account_user_id = viewer_id and p.lifecycle_state = 'active'
  order by p.slot;
end;
$body$;

revoke all on function public.list_health_profiles() from public, anon, authenticated, service_role;
grant execute on function public.list_health_profiles() to authenticated;

commit;

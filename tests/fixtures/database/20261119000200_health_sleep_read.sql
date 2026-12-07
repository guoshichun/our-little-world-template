-- Review for an empty local test database.
-- Verify that health_private is outside the project's exposed Data API schemas.
begin;

do $guard$
begin
  if to_regclass('public.authorized_users') is null
     or to_regclass('health_private.health_profiles') is null
     or to_regclass('health_private.sleep_records') is null
     or to_regprocedure('auth.uid()') is null
     or to_regprocedure('public.list_health_profiles()') is null then
    raise exception 'Health foundations and profile read must be initialized first';
  end if;

  if (
    select count(*) from pg_catalog.pg_class
    where oid in ('health_private.health_profiles'::regclass, 'health_private.sleep_records'::regclass)
      and relrowsecurity and relforcerowsecurity
  ) <> 2 then
    raise exception 'Health profile and sleep tables must use forced RLS';
  end if;
end;
$guard$;

create function public.list_health_sleep_records(p_profile_id uuid)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $body$
declare
  viewer_id uuid := auth.uid();
  profile_epoch bigint;
  profile_timezone text;
  ambiguous_version boolean;
  records jsonb;
begin
  if viewer_id is null or p_profile_id is null or not exists (
    select 1 from public.authorized_users a where a.user_id = viewer_id
  ) then
    raise exception 'Sleep record access denied' using errcode = 'PT403';
  end if;

  select p.data_epoch, p.report_timezone into profile_epoch, profile_timezone
  from health_private.health_profiles p
  where p.account_user_id = viewer_id and p.profile_id = p_profile_id
    and p.lifecycle_state = 'active';
  if not found then
    raise exception 'Sleep record access denied' using errcode = 'PT403';
  end if;

  -- A stable function reads the profile and sleep rows from the same snapshot.
  -- When versions overlap for a visible record, require a publication rule.
  with recent as (
    select r.id, r.profile_id, r.wake_date, r.start_ns, r.end_ns, r.report_timezone,
      r.totals_ns ->> 'asleep' as asleep_ns, r.totals_ns ->> 'rem' as rem_ns, r.rem_status,
      count(*) over (partition by r.record_key) as versions
    from health_private.sleep_records r
    where r.account_user_id = viewer_id and r.profile_id = p_profile_id
      and r.is_current and r.input_epoch = profile_epoch and r.report_timezone = profile_timezone
    order by r.wake_date desc, r.start_ns desc, r.id desc
    limit 30
  )
  select coalesce(bool_or(r.versions > 1), false),
    coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'profile_id', r.profile_id, 'wake_date', r.wake_date,
      'start_ns', r.start_ns::text, 'end_ns', r.end_ns::text,
      'report_timezone', r.report_timezone, 'asleep_ns', r.asleep_ns,
      'rem_ns', r.rem_ns, 'rem_status', r.rem_status
    ) order by r.wake_date desc, r.start_ns desc, r.id desc), '[]'::jsonb)
  into ambiguous_version, records
  from recent r;

  if ambiguous_version then
    raise exception 'Sleep record model version is ambiguous' using errcode = 'PT409';
  end if;
  return records;
end;
$body$;

revoke all on function public.list_health_sleep_records(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_health_sleep_records(uuid) to authenticated;

commit;

\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
begin isolation level repeatable read read only;
set local timezone = 'UTC';

select (to_regclass('health_private.manual_sleep_entries') is not null) as has_manual \gset
\if :has_manual
select $query$
  select jsonb_build_object(
    'id', e.id, 'kind','legacy_manual', 'account_user_id',e.account_user_id,'profile_id',e.profile_id,
    'start_ns',e.start_ns::text,'end_ns',e.end_ns::text,'wake_date',e.wake_date,'report_timezone',e.report_timezone,
    'asleep_ns',e.asleep_ns::text,'rem_ns',e.rem_ns::text,'deep_ns',e.deep_ns::text,'core_ns',e.core_ns::text,
    'revision',e.revision,'created_at',e.created_at,'updated_at',e.updated_at,'deleted_at',e.deleted_at
  ) from health_private.manual_sleep_entries e
$query$ as manual_query \gset
\else
select 'select null::jsonb where false' as manual_query \gset
\endif

with modeled(payload) as (
  select jsonb_build_object(
    'id',r.id,'kind','legacy_model','account_user_id',r.account_user_id,'profile_id',r.profile_id,
    'start_ns',r.start_ns::text,'end_ns',r.end_ns::text,'wake_date',r.wake_date,'report_timezone',r.report_timezone,
    'record_key',r.record_key,'model_version',r.model_version,'input_epoch',r.input_epoch::text,'is_current',r.is_current,
    'totals_ns',r.totals_ns,'rem_status',r.rem_status,'quality_flags',r.quality_flags,
    'computed_at',r.computed_at,'created_at',r.created_at,'updated_at',r.updated_at
  ) from health_private.sleep_records r
), manual(payload) as (
  :manual_query
), all_rows as (
  select payload from modeled union all select payload from manual
)
select jsonb_build_object(
  'format','olh-legacy-sleep-v1',
  'profiles', coalesce((
    select jsonb_agg(jsonb_build_object(
      'account_user_id',p.account_user_id,'profile_id',p.profile_id,'lifecycle_state',p.lifecycle_state,
      'data_epoch',p.data_epoch::text,'report_timezone',p.report_timezone
    ) order by p.profile_id)
    from health_private.health_profiles p
  ), '[]'::jsonb),
  'rows', coalesce((select jsonb_agg(payload order by payload->>'kind',payload->>'id') from all_rows), '[]'::jsonb)
);
commit;

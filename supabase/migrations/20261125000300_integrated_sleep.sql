begin;

alter table public.health_records add constraint health_records_sleep_parent_key
  unique (id, owner_user_id, kind, recorded_on);

create function olh_private.sleep_zone(p_zone text) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce((p_zone = 'UTC' or p_zone ~ '^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)+$')
    and p_zone !~ '^(posix|right)/'
    and exists(select from pg_timezone_names where name = p_zone), false)
$$;

-- Round-trip each candidate through the named zone. A gap yields no candidate.
-- A fold requires the user to choose which of the two instants they meant.
create function olh_private.sleep_wall_instant(p_local text, p_zone text, p_fold text) returns timestamptz
language plpgsql stable set search_path = pg_catalog as $$
declare
  wall timestamp;
  provisional timestamptz;
  early timestamptz;
  late timestamptz;
begin
  if not olh_private.sleep_zone(p_zone) or p_local is null
    or p_local !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$'
    or coalesce(p_fold,'') not in ('','earlier','later') then
    raise sqlstate 'PT400' using message = 'Invalid local date or time zone';
  end if;
  wall := p_local::timestamp;
  if extract(year from wall) < 1900 then
    raise sqlstate 'PT400' using message = 'Date outside the supported range';
  end if;
  provisional := wall at time zone p_zone;
  select min(candidate), max(candidate) into early, late from (
    select (wall at time zone 'UTC') - ((sample at time zone p_zone) - (sample at time zone 'UTC')) as candidate
    from unnest(array[
      provisional - interval '48 hours', provisional - interval '6 hours',
      provisional, provisional + interval '6 hours', provisional + interval '48 hours'
    ]) as samples(sample)
  ) offsets where candidate at time zone p_zone = wall;
  if early is null then raise sqlstate 'PT422' using message = 'Nonexistent local time'; end if;
  if early <> late and coalesce(p_fold,'') = '' then
    raise sqlstate 'PT409' using message = 'Ambiguous local time';
  end if;
  return case when p_fold = 'later' then late else early end;
end;
$$;

create table public.sleep_details (
  record_id uuid primary key,
  owner_user_id uuid not null,
  parent_kind text generated always as ('sleep') stored,
  wake_date date not null,
  report_timezone text not null check (olh_private.sleep_zone(report_timezone)),
  start_ns text not null check (start_ns ~ '^-?(0|[1-9][0-9]{0,29})$'),
  end_ns text not null check (end_ns ~ '^-?(0|[1-9][0-9]{0,29})$'),
  asleep_ns text check (asleep_ns ~ '^(0|[1-9][0-9]{0,29})$'),
  rem_ns text check (rem_ns ~ '^(0|[1-9][0-9]{0,29})$'),
  deep_ns text check (deep_ns ~ '^(0|[1-9][0-9]{0,29})$'),
  core_ns text check (core_ns ~ '^(0|[1-9][0-9]{0,29})$'),
  rem_status text not null default 'missing' check (rem_status in ('complete','partial','missing')),
  category text not null check (category in ('night','nap','unspecified')),
  source text not null check (source in ('manual','legacy_manual','legacy_model')),
  start_fold text check (start_fold in ('earlier','later')),
  end_fold text check (end_fold in ('earlier','later')),
  quality_flags text[] not null default '{}' check (cardinality(quality_flags) <= 32 and array_position(quality_flags,null) is null),
  version integer not null default 1 check (version > 0),
  foreign key (record_id,owner_user_id,parent_kind,wake_date)
    references public.health_records(id,owner_user_id,kind,recorded_on) deferrable initially deferred,
  check (start_ns::numeric >= -62135596800000000000 and end_ns::numeric < 253402300800000000000
    and end_ns::numeric > start_ns::numeric),
  check (asleep_ns::numeric <= end_ns::numeric - start_ns::numeric),
  check (coalesce(rem_ns::numeric,0) + coalesce(core_ns::numeric,0) + coalesce(deep_ns::numeric,0)
     <= coalesce(asleep_ns::numeric,end_ns::numeric - start_ns::numeric)),
  check (wake_date = (to_timestamp(floor(end_ns::numeric / 1000000000)::double precision)
     at time zone report_timezone)::date),
  check ((rem_status = 'missing') = (rem_ns is null)),
  check (rem_status <> 'partial' or rem_ns::numeric > 0),
  check (source <> 'manual' or (rem_ns is null and core_ns is null and deep_ns is null))
);
create index on public.sleep_details (owner_user_id, wake_date desc, record_id);
create index on public.sleep_details (wake_date desc, record_id);

-- The immutable source identity survives ordinary parent soft deletion.
create table olh_private.sleep_import_items (
  source_id uuid not null,
  source_kind text not null check (source_kind in ('legacy_manual','legacy_model')),
  target_record uuid not null unique references public.sleep_details(record_id),
  owner_user_id uuid not null references public.profiles(user_id),
  source_snapshot jsonb not null,
  imported_at timestamptz not null default now(),
  primary key (source_id, source_kind)
);
-- A regenerated model row can have a different ID for the same legacy episode.
-- Review such revisions separately instead of silently counting the episode twice.
create unique index sleep_import_model_episode on olh_private.sleep_import_items (
  (source_snapshot->>'account_user_id'), (source_snapshot->>'profile_id'),
  (source_snapshot->>'report_timezone'), (source_snapshot->>'record_key')
) where source_kind = 'legacy_model';

alter table public.sleep_details enable row level security;
alter table public.sleep_details force row level security;
alter table olh_private.sleep_import_items enable row level security;
alter table olh_private.sleep_import_items force row level security;
revoke all on public.sleep_details, olh_private.sleep_import_items from public, anon, authenticated, service_role;
grant select on public.sleep_details to authenticated;
create policy olh_sleep_visible_parent on public.sleep_details for select to authenticated
using (exists(select from public.health_records r
  where r.id = record_id and r.owner_user_id = sleep_details.owner_user_id and r.kind = 'sleep' and r.deleted_at is null));

grant select, insert, update on public.sleep_details to olh_stage29_executor;
create policy executor on public.sleep_details for all to olh_stage29_executor using (true) with check (true);

-- Preserve the generic record API for existing text records. Structured sleep has one writer.
create or replace function public.olh_save_record(p_id uuid, p_kind text, p_title text, p_notes text, p_recorded_on date) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := olh_private.require_actor();
  record_id uuid;
begin
  if p_id is null then
    insert into public.health_records(owner_user_id, kind, title, notes, recorded_on)
      values(actor, p_kind, btrim(p_title), p_notes, p_recorded_on) returning id into record_id;
  else
    if exists (select from public.sleep_details d join public.health_records r on r.id=d.record_id
      where d.record_id=p_id and d.owner_user_id=actor and r.deleted_at is null) then
      raise sqlstate 'PT409' using message = 'Use the structured sleep editor';
    end if;
    update public.health_records set kind = p_kind, title = btrim(p_title), notes = p_notes,
      recorded_on = p_recorded_on, updated_at = clock_timestamp()
      where id = p_id and owner_user_id = actor and deleted_at is null returning id into record_id;
    if not found then raise sqlstate 'PT404' using message = 'Record unavailable'; end if;
  end if;
  return record_id;
end;
$$;

create function public.olh_save_sleep(
  p_id uuid, p_version integer, p_local_start text, p_local_end text,
  p_start_fold text, p_end_fold text, p_zone text, p_category text,
  p_asleep_minutes integer, p_title text, p_notes text
) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := olh_private.require_actor();
  target public.sleep_details%rowtype;
  start_at timestamptz;
  end_at timestamptz;
  day date;
  duration_ns text;
  identifier uuid := p_id;
begin
  perform pg_advisory_xact_lock(38429, 1);
  if p_id is not null then
    select d.* into target from public.sleep_details d join public.health_records r on r.id = d.record_id
      where d.record_id = p_id and d.owner_user_id = actor and r.deleted_at is null;
    if not found then raise sqlstate 'PT404' using message = 'Sleep record unavailable'; end if;
    if p_version is distinct from target.version then
      raise sqlstate 'PT412' using message = 'Sleep record changed';
    end if;
    if target.source <> 'manual' then
      update public.health_records set title = btrim(p_title), notes = p_notes, updated_at = clock_timestamp()
        where id = p_id and owner_user_id = actor;
      update public.sleep_details set category = p_category, version = version + 1 where record_id = p_id;
      return p_id;
    end if;
  end if;

  start_at := olh_private.sleep_wall_instant(p_local_start,p_zone,p_start_fold);
  end_at := olh_private.sleep_wall_instant(p_local_end,p_zone,p_end_fold);
  if end_at <= start_at or p_asleep_minutes < 0 or p_asleep_minutes::numeric * 60 > extract(epoch from end_at - start_at) then
    raise sqlstate 'PT400' using message = 'Inconsistent sleep time or elapsed minutes';
  end if;
  day := (end_at at time zone p_zone)::date;
  duration_ns := (p_asleep_minutes::numeric * 60000000000)::text;
  if p_id is null then
    insert into public.health_records(owner_user_id,kind,title,notes,recorded_on)
      values (actor,'sleep',btrim(p_title),p_notes,day) returning id into identifier;
    insert into public.sleep_details(record_id,owner_user_id,wake_date,report_timezone,start_ns,end_ns,asleep_ns,category,source,start_fold,end_fold)
      values (identifier,actor,day,p_zone,(extract(epoch from start_at)*1000000000)::numeric(30,0)::text,
        (extract(epoch from end_at)*1000000000)::numeric(30,0)::text,duration_ns,p_category,'manual',nullif(p_start_fold,''),nullif(p_end_fold,''));
  else
    update public.health_records set title = btrim(p_title), notes = p_notes, recorded_on = day, updated_at = clock_timestamp()
      where id = identifier and owner_user_id = actor;
    update public.sleep_details set wake_date = day, report_timezone = p_zone,
      start_ns = (extract(epoch from start_at)*1000000000)::numeric(30,0)::text,
      end_ns = (extract(epoch from end_at)*1000000000)::numeric(30,0)::text,
      asleep_ns = duration_ns, category = p_category, start_fold = nullif(p_start_fold,''), end_fold = nullif(p_end_fold,''), version = version + 1
      where record_id = identifier;
  end if;
  return identifier;
end;
$$;

-- Operator-only import. Consent mapping is supplied by the audited offline runner.
-- Exact source replays skip. Changed source or ownership is rejected and cannot overwrite history.
create role olh_sleep_importer nologin noinherit nobypassrls;
grant olh_sleep_importer to current_user;
grant usage on schema olh_private to olh_sleep_importer;

create function olh_private.import_sleep(p_owner uuid,p_row jsonb) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  previous olh_private.sleep_import_items%rowtype;
  input_id uuid := (p_row->>'id')::uuid;
  input_kind text := p_row->>'kind';
  day date := (p_row->>'wake_date')::date;
  identifier uuid;
  totals jsonb;
begin
  if input_kind not in ('legacy_manual','legacy_model') or input_id is null or not exists (
    select from public.profiles p join auth.users u on u.id=p.user_id
    where p.user_id=p_owner and u.email_confirmed_at is not null and not u.is_anonymous
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
  ) then raise sqlstate 'PT400' using message = 'Unknown import kind or destination profile'; end if;
  perform pg_advisory_xact_lock(38431, 1);
  select * into previous from olh_private.sleep_import_items where source_id = input_id and source_kind = input_kind;
  if found then
    if previous.owner_user_id is distinct from p_owner or previous.source_snapshot is distinct from p_row then
      raise sqlstate 'PT409' using message = 'Source identity conflicts with the imported snapshot';
    end if;
    return 'already_imported';
  end if;
  totals := case when input_kind='legacy_model' then p_row->'totals_ns' else p_row end;
  insert into public.health_records(owner_user_id,kind,title,notes,recorded_on,created_at,updated_at)
    values (p_owner,'sleep',case input_kind when 'legacy_manual' then '历史手动睡眠' else '历史睡眠汇总' end,
      '',day,(p_row->>'created_at')::timestamptz,(p_row->>'updated_at')::timestamptz)
    returning id into identifier;
  insert into public.sleep_details(record_id,owner_user_id,wake_date,report_timezone,start_ns,end_ns,
    asleep_ns,rem_ns,deep_ns,core_ns,rem_status,category,source,quality_flags)
    values (identifier,p_owner,day,p_row->>'report_timezone',p_row->>'start_ns',p_row->>'end_ns',
      case when input_kind='legacy_model' then totals->>'asleep' else totals->>'asleep_ns' end,
      case when input_kind='legacy_model' then totals->>'rem' else totals->>'rem_ns' end,
      case when input_kind='legacy_model' then totals->>'deep' else totals->>'deep_ns' end,
      case when input_kind='legacy_model' then totals->>'core' else totals->>'core_ns' end,
      case when input_kind='legacy_model' then p_row->>'rem_status'
        when totals->>'rem_ns' is null then 'missing' else 'complete' end,
      'unspecified',input_kind,array(select jsonb_array_elements_text(coalesce(p_row->'quality_flags','[]'::jsonb))));
  insert into olh_private.sleep_import_items(source_id,source_kind,target_record,owner_user_id,source_snapshot)
    values (input_id,input_kind,identifier,p_owner,p_row);
  return 'imported';
end;
$$;

revoke execute on function olh_private.sleep_zone(text),olh_private.sleep_wall_instant(text,text,text),
  olh_private.import_sleep(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function olh_private.sleep_zone(text),olh_private.sleep_wall_instant(text,text,text) to olh_stage29_executor;
grant execute on function olh_private.import_sleep(uuid,jsonb) to olh_sleep_importer;
grant create on schema public to olh_stage29_executor;
alter function public.olh_save_sleep(uuid,integer,text,text,text,text,text,text,integer,text,text) owner to olh_stage29_executor;
revoke create on schema public from olh_stage29_executor;
revoke all on function public.olh_save_sleep(uuid,integer,text,text,text,text,text,text,integer,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.olh_save_sleep(uuid,integer,text,text,text,text,text,text,integer,text,text) to authenticated;

commit;

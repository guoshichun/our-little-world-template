begin;

do $$
begin
  if to_regclass('public.authorized_users') is not null or to_regnamespace('health_private') is not null then
    raise exception 'Use a fresh, independent Our Little Health database';
  end if;
  if not exists (select from pg_roles where rolname = current_user and (rolbypassrls or rolsuper)) then
    raise exception 'Installing the caller-bound Auth verifier requires the local migration administrator';
  end if;
end;
$$;

create role olh_stage29_executor nologin noinherit nobypassrls;
grant olh_stage29_executor to current_user;
create schema olh_private;
revoke all on schema olh_private from public, anon, authenticated;
grant usage on schema olh_private to authenticated;
grant usage, create on schema public, olh_private to olh_stage29_executor;

create table public.profiles (
  user_id uuid primary key references auth.users(id),
  display_name text not null default '我的档案' check (char_length(btrim(display_name)) between 1 and 80),
  created_at timestamptz not null default now()
);

create table public.pairings (
  id uuid primary key default gen_random_uuid(),
  invited_by uuid not null references public.profiles(user_id),
  accepted_by uuid not null references public.profiles(user_id),
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  check (invited_by <> accepted_by)
);
create index on public.pairings (invited_by);
create index on public.pairings (accepted_by);

-- The primary key is the database-enforced one-active-pair constraint across both sides.
create table olh_private.active_pair_members (
  user_id uuid primary key references public.profiles(user_id),
  pairing_id uuid not null references public.pairings(id),
  seat smallint not null check (seat in (1, 2)),
  unique (pairing_id, seat)
);

create table public.pairing_invitations (
  id uuid primary key default gen_random_uuid(),
  invited_by uuid not null references public.profiles(user_id),
  recipient_hash bytea not null,
  code_hash bytea not null unique,
  status text not null default 'pending' check (status in ('pending','accepted','declined','cancelled','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  check (expires_at > created_at and expires_at <= created_at + interval '24 hours')
);
create index on public.pairing_invitations (invited_by, created_at desc);
create unique index on public.pairing_invitations (invited_by) where status = 'pending';

create table public.health_records (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.profiles(user_id),
  kind text not null check (kind in ('sleep','note','metric','symptom','medication','visit')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  notes text not null check (char_length(notes) <= 4000),
  recorded_on date not null check (recorded_on between date '1900-01-01' and date '9999-12-31'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, owner_user_id)
);
create index on public.health_records (owner_user_id, recorded_on desc) where deleted_at is null;

create table public.record_share_grants (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null,
  owner_user_id uuid not null references public.profiles(user_id),
  grantee_user_id uuid not null references public.profiles(user_id),
  pairing_id uuid not null references public.pairings(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  foreign key (record_id, owner_user_id) references public.health_records(id, owner_user_id),
  check (owner_user_id <> grantee_user_id)
);
create index on public.record_share_grants (record_id, owner_user_id);
create index on public.record_share_grants (owner_user_id, created_at desc);
create index on public.record_share_grants (grantee_user_id, record_id) where revoked_at is null;
create index on public.record_share_grants (pairing_id) where revoked_at is null;
create unique index on public.record_share_grants (record_id, grantee_user_id) where revoked_at is null;

do $$
declare relation regclass;
begin
  foreach relation in array array[
    'public.profiles'::regclass, 'public.pairings'::regclass, 'olh_private.active_pair_members'::regclass,
    'public.pairing_invitations'::regclass, 'public.health_records'::regclass, 'public.record_share_grants'::regclass
  ] loop
    execute format('alter table %s enable row level security', relation);
    execute format('alter table %s force row level security', relation);
    execute format('revoke all on %s from public, anon, authenticated, service_role', relation);
    execute format('grant select, insert, update on %s to olh_stage29_executor', relation);
    execute format('create policy executor on %s for all to olh_stage29_executor using (true) with check (true)', relation);
  end loop;
end;
$$;
grant delete on olh_private.active_pair_members to olh_stage29_executor;

-- Only this zero-argument verifier reads the platform's RLS-protected Auth tables.
-- Its install-time owner can read them. The application command role cannot.
create function olh_private.verified_identity() returns table (user_id uuid, email_hash bytea)
language sql stable security definer set search_path = pg_catalog as $$
  select u.id, sha256(convert_to(lower(btrim(u.email)), 'UTF8')) from auth.users u
  join auth.sessions s on s.user_id = u.id
  where u.id = auth.uid() and u.email_confirmed_at is not null
    and nullif(btrim(u.email), '') is not null
    and (u.banned_until is null or u.banned_until <= statement_timestamp())
    and coalesce(auth.jwt()->>'is_anonymous', 'false') = 'false'
    and s.id = case when pg_input_is_valid(auth.jwt()->>'session_id', 'uuid')
      then (auth.jwt()->>'session_id')::uuid end
    and (s.not_after is null or s.not_after > statement_timestamp())
$$;

create function olh_private.actor() returns uuid
language sql stable security definer set search_path = pg_catalog as $$
  select user_id from olh_private.verified_identity()
$$;

create function olh_private.require_actor() returns uuid
language plpgsql stable set search_path = pg_catalog as $$
declare actor uuid := olh_private.actor();
begin
  if actor is null then raise sqlstate 'PT401' using message = 'Verified session required'; end if;
  return actor;
end;
$$;

create function olh_private.ensure_profile() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.email_confirmed_at is not null and nullif(btrim(new.email), '') is not null and not new.is_anonymous then
    insert into public.profiles (user_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger olh_confirmed_profile after insert or update of email_confirmed_at on auth.users
for each row execute function olh_private.ensure_profile();

create function olh_private.can_read_shared(p_record uuid, p_owner uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (
    select from public.record_share_grants g
    join public.pairings p on p.id = g.pairing_id and p.ended_at is null
    join olh_private.active_pair_members caller on caller.pairing_id = p.id and caller.user_id = g.grantee_user_id
    join olh_private.active_pair_members owner_member on owner_member.pairing_id = p.id and owner_member.user_id = g.owner_user_id
    where g.record_id = p_record and g.owner_user_id = p_owner
      and g.grantee_user_id = olh_private.actor() and g.revoked_at is null
  )
$$;

grant select on public.profiles, public.pairings, public.health_records, public.record_share_grants to authenticated;
grant select (id, invited_by, status, created_at, expires_at) on public.pairing_invitations to authenticated;
create policy read_own on public.profiles for select to authenticated
  using (user_id = (select olh_private.actor()));
create policy read_member on public.pairings for select to authenticated
  using ((select olh_private.actor()) in (invited_by, accepted_by));
create policy read_issued on public.pairing_invitations for select to authenticated
  using (invited_by = (select olh_private.actor()));
create policy read_record on public.health_records for select to authenticated
  using (deleted_at is null and (owner_user_id = (select olh_private.actor()) or olh_private.can_read_shared(id, owner_user_id)));
create policy read_own_grants on public.record_share_grants for select to authenticated
  using (owner_user_id = (select olh_private.actor()));

create function public.olh_update_profile(p_display_name text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := olh_private.require_actor();
begin
  update public.profiles set display_name = btrim(p_display_name) where user_id = actor;
  if not found then raise sqlstate 'PT404' using message = 'Profile unavailable'; end if;
end;
$$;

create function public.olh_create_invitation(p_email text) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := olh_private.require_actor();
  target text := lower(btrim(p_email));
  code text;
begin
  if target is null or char_length(target) > 254 or target !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or exists (select from olh_private.verified_identity() where email_hash = sha256(convert_to(target, 'UTF8'))) then
    raise sqlstate 'PT400' using message = 'Invalid invitation address';
  end if;
  perform pg_advisory_xact_lock(38429, 1);
  if exists (select from olh_private.active_pair_members where user_id = actor) then
    raise sqlstate 'PT409' using message = 'Pairing unavailable';
  end if;
  update public.pairing_invitations set status = 'expired' where invited_by = actor
    and status = 'pending' and expires_at <= clock_timestamp();
  if exists (select from public.pairing_invitations where invited_by = actor and status = 'pending') then
    raise sqlstate 'PT409' using message = 'There is already a pending invitation';
  end if;
  code := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.pairing_invitations(invited_by, recipient_hash, code_hash)
    values(actor, sha256(convert_to(target, 'UTF8')), sha256(convert_to(code, 'UTF8')));
  return code;
end;
$$;

create function public.olh_respond_invitation(p_code text, p_accept boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := olh_private.require_actor();
  invitation public.pairing_invitations%rowtype;
  new_pair uuid;
begin
  if p_code is null or p_code !~ '^[a-f0-9]{64}$' or p_accept is null then
    raise sqlstate 'PT404' using message = 'Invitation unavailable';
  end if;
  perform pg_advisory_xact_lock(38429, 1);
  select i.* into invitation from public.pairing_invitations i
    join olh_private.verified_identity() recipient on recipient.user_id = actor
    where i.code_hash = sha256(convert_to(p_code, 'UTF8'))
      and i.recipient_hash = recipient.email_hash
      and i.invited_by <> actor and i.status = 'pending' and i.expires_at > clock_timestamp()
    for update of i;
  if not found then raise sqlstate 'PT404' using message = 'Invitation unavailable'; end if;
  if not p_accept then
    update public.pairing_invitations set status = 'declined' where id = invitation.id;
    return null;
  end if;
  if exists (select from olh_private.active_pair_members where user_id in (actor, invitation.invited_by)) then
    raise sqlstate 'PT409' using message = 'Pairing unavailable';
  end if;
  insert into public.pairings(invited_by, accepted_by) values(invitation.invited_by, actor) returning id into new_pair;
  insert into olh_private.active_pair_members(user_id, pairing_id, seat)
    values (invitation.invited_by, new_pair, 1), (actor, new_pair, 2);
  update public.pairing_invitations set status = 'accepted' where id = invitation.id;
  update public.pairing_invitations set status = 'cancelled' where status = 'pending' and invited_by in (actor, invitation.invited_by);
  return new_pair;
end;
$$;

create function public.olh_cancel_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := olh_private.require_actor();
begin
  perform pg_advisory_xact_lock(38429, 1);
  update public.pairing_invitations set status = 'cancelled'
    where id = p_invitation and invited_by = actor and status = 'pending';
  if not found then raise sqlstate 'PT404' using message = 'Invitation unavailable'; end if;
end;
$$;

create function public.olh_end_pairing(p_pairing uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := olh_private.require_actor();
begin
  perform pg_advisory_xact_lock(38429, 1);
  update public.pairings set ended_at = clock_timestamp() where id = p_pairing
    and ended_at is null and actor in (invited_by, accepted_by);
  if not found then raise sqlstate 'PT404' using message = 'Pairing unavailable'; end if;
  update public.record_share_grants set revoked_at = clock_timestamp() where pairing_id = p_pairing and revoked_at is null;
  delete from olh_private.active_pair_members where pairing_id = p_pairing;
end;
$$;

create function public.olh_save_record(p_id uuid, p_kind text, p_title text, p_notes text, p_recorded_on date) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := olh_private.require_actor();
  record_id uuid;
begin
  if p_id is null then
    insert into public.health_records(owner_user_id, kind, title, notes, recorded_on)
      values(actor, p_kind, btrim(p_title), p_notes, p_recorded_on) returning id into record_id;
  else
    update public.health_records set kind = p_kind, title = btrim(p_title), notes = p_notes,
      recorded_on = p_recorded_on, updated_at = clock_timestamp()
      where id = p_id and owner_user_id = actor and deleted_at is null returning id into record_id;
    if not found then raise sqlstate 'PT404' using message = 'Record unavailable'; end if;
  end if;
  return record_id;
end;
$$;

create function public.olh_remove_record(p_record uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := olh_private.require_actor();
begin
  perform pg_advisory_xact_lock(38429, 1);
  update public.health_records set deleted_at = clock_timestamp(), updated_at = clock_timestamp()
    where id = p_record and owner_user_id = actor and deleted_at is null;
  if not found then raise sqlstate 'PT404' using message = 'Record unavailable'; end if;
  update public.record_share_grants set revoked_at = clock_timestamp() where record_id = p_record and revoked_at is null;
end;
$$;

create function public.olh_share_record(p_record uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := olh_private.require_actor();
  recipient uuid;
  pair uuid;
  grant_id uuid;
begin
  perform pg_advisory_xact_lock(38429, 1);
  if not exists (select from public.health_records where id = p_record and owner_user_id = actor and deleted_at is null) then
    raise sqlstate 'PT404' using message = 'Record unavailable';
  end if;
  select m.pairing_id, member.user_id into pair, recipient from olh_private.active_pair_members m
    join olh_private.active_pair_members member on member.pairing_id = m.pairing_id and member.seat <> m.seat
    join public.pairings p on p.id = m.pairing_id and p.ended_at is null
    where m.user_id = actor;
  if not found then raise sqlstate 'PT409' using message = 'Pairing unavailable'; end if;
  select id into grant_id from public.record_share_grants where record_id = p_record
    and grantee_user_id = recipient and pairing_id = pair and revoked_at is null;
  if found then return grant_id; end if;
  insert into public.record_share_grants(record_id, owner_user_id, grantee_user_id, pairing_id)
    values(p_record, actor, recipient, pair) returning id into grant_id;
  return grant_id;
end;
$$;

create function public.olh_revoke_share(p_grant uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := olh_private.require_actor();
begin
  perform pg_advisory_xact_lock(38429, 1);
  update public.record_share_grants set revoked_at = coalesce(revoked_at, clock_timestamp())
    where id = p_grant and owner_user_id = actor;
  if not found then raise sqlstate 'PT404' using message = 'Share unavailable'; end if;
end;
$$;

-- No application JWT is a member of the private command role.
revoke execute on all functions in schema olh_private from public, anon, authenticated, service_role;
grant execute on function olh_private.verified_identity() to olh_stage29_executor;
grant execute on function olh_private.actor(), olh_private.can_read_shared(uuid, uuid) to authenticated;
do $$
declare routine regprocedure;
begin
  foreach routine in array array[
    'olh_private.actor()'::regprocedure,
    'olh_private.require_actor()'::regprocedure,
    'olh_private.ensure_profile()'::regprocedure,
    'olh_private.can_read_shared(uuid,uuid)'::regprocedure,
    'public.olh_update_profile(text)'::regprocedure,
    'public.olh_create_invitation(text)'::regprocedure,
    'public.olh_respond_invitation(text,boolean)'::regprocedure,
    'public.olh_cancel_invitation(uuid)'::regprocedure,
    'public.olh_end_pairing(uuid)'::regprocedure,
    'public.olh_save_record(uuid,text,text,text,date)'::regprocedure,
    'public.olh_remove_record(uuid)'::regprocedure,
    'public.olh_share_record(uuid)'::regprocedure,
    'public.olh_revoke_share(uuid)'::regprocedure
  ] loop
    execute format('alter function %s owner to olh_stage29_executor', routine);
    if (select pronamespace = 'public'::regnamespace from pg_proc where oid = routine) then
      execute format('revoke all on function %s from public, anon, authenticated, service_role', routine);
      execute format('grant execute on function %s to authenticated', routine);
    end if;
  end loop;
end;
$$;
revoke create on schema public, olh_private from olh_stage29_executor;

commit;

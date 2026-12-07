begin;

create role olh_attachment_proxy nologin noinherit nobypassrls;
grant olh_attachment_proxy to current_user;
grant usage on schema olh_private to olh_attachment_proxy;

create table public.health_attachments (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,
  record_id uuid not null,
  bucket text not null default 'olh-private-attachments' check (bucket = 'olh-private-attachments'),
  object_key text not null default (replace(gen_random_uuid()::text, '-', '') || '/' || replace(gen_random_uuid()::text, '-', ''))
    check (object_key ~ '^[0-9a-f]{32}/[0-9a-f]{32}$'),
  file_name text not null check (char_length(file_name) between 1 and 160),
  mime text not null check (mime in ('application/pdf','image/jpeg','image/png','image/webp')),
  byte_size integer not null check (byte_size between 1 and 3145728),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending','ready','delete_pending','deleted')),
  created_at timestamptz not null default now(),
  upload_deadline timestamptz not null default (now() + interval '5 minutes'),
  ready_at timestamptz,
  deleted_at timestamptz,
  foreign key (record_id, owner_user_id) references public.health_records(id, owner_user_id),
  unique (bucket, object_key),
  check (status <> 'ready' or ready_at is not null),
  check ((status = 'deleted') = (deleted_at is not null))
);
create index on public.health_attachments (record_id, owner_user_id, created_at, id);
create index on public.health_attachments (owner_user_id, upload_deadline) where status in ('pending', 'delete_pending');

create table olh_private.attachment_audit (
  id uuid primary key default gen_random_uuid(),
  attachment_id uuid not null references public.health_attachments(id),
  owner_user_id uuid not null,
  state text not null check (state in ('pending','ready','delete_pending','deleted')),
  created_at timestamptz not null default now()
);
create index on olh_private.attachment_audit (attachment_id, created_at);

alter table public.health_attachments enable row level security;
alter table public.health_attachments force row level security;
alter table olh_private.attachment_audit enable row level security;
alter table olh_private.attachment_audit force row level security;
revoke all on public.health_attachments, olh_private.attachment_audit from public, anon, authenticated, service_role;
grant select (id, owner_user_id, record_id, file_name, mime, byte_size, status, created_at)
  on public.health_attachments to authenticated;

create policy health_attachment_read on public.health_attachments for select to authenticated
using (
  (status = 'ready' or (status = 'delete_pending' and ready_at is not null and owner_user_id = (select olh_private.actor())))
    and exists (select from public.health_records r where r.id = record_id and r.owner_user_id = health_attachments.owner_user_id)
);

-- This blanket restriction cannot be opened by a permissive policy on another bucket.
-- Only the application's server-side Storage adapter uses the platform bypass credential.
create policy olh_closed_object_api on storage.objects as restrictive for all to anon, authenticated
using (bucket_id <> 'olh-private-attachments') with check (bucket_id <> 'olh-private-attachments');
create policy olh_closed_bucket_api on storage.buckets as restrictive for all to anon, authenticated
using (id <> 'olh-private-attachments') with check (id <> 'olh-private-attachments');

-- Only these private entry points have an install-time owner capable of reading Auth sessions.
-- The proxy SQL role cannot read application tables, Auth rows, or Storage metadata directly.
create function olh_private.attachment_live(p_user uuid, p_sid uuid) returns boolean
language sql stable set search_path = pg_catalog as $$
  select exists (
    select from auth.sessions s join auth.users u on u.id = s.user_id
    where s.id = p_sid and s.user_id = p_user and (s.not_after is null or s.not_after > statement_timestamp())
     and u.email_confirmed_at is not null and not u.is_anonymous
     and (u.banned_until is null or u.banned_until <= statement_timestamp())
  )
$$;

create function olh_private.attachment_resolve(p_user uuid, p_sid uuid, p_attachment uuid)
returns table (id uuid, object_key text, file_name text, mime text, byte_size integer, sha256 text, scope uuid)
language sql stable security definer set search_path = pg_catalog as $$
  select a.id, a.object_key, a.file_name, a.mime, a.byte_size, a.sha256,
    case when a.owner_user_id = p_user then a.owner_user_id else g.id end
  from public.health_attachments a
  join public.health_records r on r.id = a.record_id and r.owner_user_id = a.owner_user_id and r.deleted_at is null
  left join (
    public.record_share_grants g
    join public.pairings p on p.id = g.pairing_id and p.ended_at is null
    join olh_private.active_pair_members recipient on recipient.pairing_id = g.pairing_id and recipient.user_id = g.grantee_user_id
    join olh_private.active_pair_members member on member.pairing_id = g.pairing_id and member.user_id = g.owner_user_id
  ) on g.record_id = r.id and g.owner_user_id = a.owner_user_id
    and g.grantee_user_id = p_user and g.revoked_at is null
  where a.id = p_attachment and a.status = 'ready'
    and (p_user = a.owner_user_id or g.id is not null)
    and olh_private.attachment_live(p_user, p_sid)
$$;

create function olh_private.attachment_reserve(p_user uuid, p_sid uuid, p_record uuid, p_name text, p_mime text,
    p_size integer, p_sha text, p_id uuid)
returns table (id uuid, object_key text)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(38429, 1);
  if olh_private.attachment_live(p_user, p_sid) and exists (
    select from public.health_records r where r.id = p_record and r.owner_user_id = p_user and r.deleted_at is null
  ) then
    return query insert into public.health_attachments as a (id, owner_user_id, record_id, file_name, mime, byte_size, sha256)
      values (p_id, p_user, p_record, p_name, p_mime, p_size, p_sha)
      returning a.id, a.object_key;
  end if;
end;
$$;

create function olh_private.attachment_finish_upload(p_user uuid, p_sid uuid, p_attachment uuid, p_key text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(38429, 1);
  update public.health_attachments a set status = 'ready', ready_at = clock_timestamp()
    where a.id = p_attachment and a.owner_user_id = p_user and a.object_key = p_key
      and a.status = 'pending' and a.upload_deadline > clock_timestamp()
      and olh_private.attachment_live(p_user, p_sid)
      and exists (select from public.health_records r where r.id = a.record_id and r.deleted_at is null);
  return found;
end;
$$;

create function olh_private.attachment_begin_delete(p_user uuid, p_sid uuid, p_attachment uuid)
returns table (id uuid, object_key text, status text)
language sql security definer set search_path = pg_catalog as $$
  update public.health_attachments a set status = case when a.status = 'deleted' then 'deleted' else 'delete_pending' end
    where a.id = p_attachment and a.owner_user_id = p_user and a.ready_at is not null
      and a.status in ('ready','delete_pending','deleted') and olh_private.attachment_live(p_user, p_sid)
    returning a.id, a.object_key, a.status
$$;

-- Only the server's own failed upload can use this exact reservation, including after logout.
create function olh_private.attachment_abandon(p_attachment uuid, p_key text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.health_attachments a set status = 'delete_pending'
    where a.id = p_attachment and a.object_key = p_key and a.ready_at is null and a.status in ('pending','delete_pending');
  return found;
end;
$$;

create function olh_private.attachment_finish_delete(p_attachment uuid, p_key text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.health_attachments a set status = 'deleted', deleted_at = clock_timestamp()
    where a.id = p_attachment and a.object_key = p_key and a.status = 'delete_pending';
  return found or exists (
    select from public.health_attachments a where a.id = p_attachment and a.object_key = p_key and a.status = 'deleted'
  );
end;
$$;

-- Requests may retry their own invisible queue. Active reservations are never cleaned.
create function olh_private.attachment_cleanup_owner(p_user uuid, p_sid uuid)
returns table (id uuid, object_key text)
language sql security definer set search_path = pg_catalog as $$
  with candidates as (
    select a.id from public.health_attachments a where a.owner_user_id = p_user
      and (a.status = 'delete_pending' or (a.status = 'pending' and a.upload_deadline < statement_timestamp()))
      and (a.ready_at is not null or a.upload_deadline < statement_timestamp())
      and olh_private.attachment_live(p_user, p_sid)
    order by a.created_at limit 8
    for update skip locked
  )
  update public.health_attachments a set status = 'delete_pending' from candidates c where a.id = c.id
    returning a.id, a.object_key
$$;

create function olh_private.attachment_record_removed() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.health_attachments set status = 'delete_pending' where record_id = new.id and status in ('ready','pending');
  return new;
end;
$$;
create trigger olh_record_attachment_cleanup after update of deleted_at on public.health_records
for each row when (old.deleted_at is null and new.deleted_at is not null)
execute function olh_private.attachment_record_removed();

create function olh_private.attachment_audit_state() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' or old.status is distinct from new.status then
    insert into olh_private.attachment_audit(attachment_id, owner_user_id, state) values (new.id, new.owner_user_id, new.status);
  end if;
  return new;
end;
$$;
create trigger olh_attachment_audit after insert or update of status on public.health_attachments
for each row execute function olh_private.attachment_audit_state();

revoke execute on function olh_private.attachment_live(uuid,uuid), olh_private.attachment_record_removed(),
  olh_private.attachment_audit_state() from public, anon, authenticated, service_role;
do $$
declare command regprocedure;
begin
  foreach command in array array[
    'olh_private.attachment_resolve(uuid,uuid,uuid)'::regprocedure,
    'olh_private.attachment_reserve(uuid,uuid,uuid,text,text,integer,text,uuid)'::regprocedure,
    'olh_private.attachment_finish_upload(uuid,uuid,uuid,text)'::regprocedure,
    'olh_private.attachment_begin_delete(uuid,uuid,uuid)'::regprocedure,
    'olh_private.attachment_abandon(uuid,text)'::regprocedure,
    'olh_private.attachment_finish_delete(uuid,text)'::regprocedure,
    'olh_private.attachment_cleanup_owner(uuid,uuid)'::regprocedure
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated, service_role', command);
    execute format('grant execute on function %s to olh_attachment_proxy', command);
  end loop;
end;
$$;

commit;

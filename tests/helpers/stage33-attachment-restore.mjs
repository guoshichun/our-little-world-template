import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const docker = process.env.OLH_STAGE29_DOCKER ?? "docker";
const source = { project: "olh_stage33_local", port: 39961, secret: process.env.OLH_ATTACHMENT_STORAGE_KEY };
const target = { project: "olh_stage33_restore", port: 39971, secret: process.env.OLH_STAGE33_RESTORE_STORAGE_KEY };
const bucket = "olh-private-attachments";
const tables = [
  "auth.users", "auth.identities", "public.profiles", "public.pairings", "olh_private.active_pair_members",
  "public.health_records", "public.sleep_details", "public.record_share_grants", "public.health_attachments",
];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha256 = value => createHash("sha256").update(value).digest("hex");

function dock(args, input) {
  try {
    return execFileSync(docker, ["--context", "desktop-linux", ...args],
      { input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`Local fixture command ${args[0]}/${args.find(arg => /^pg_(?:restore|dump)$/.test(arg)) ?? "check"} failed (exit ${error.status ?? "unknown"}).`);
  }
}

function container(env, service = "db") {
  return `supabase_${service}_${env.project}`;
}

function verifyIdentity(env, service, internal, port) {
  const format = '{{index .Config.Labels "com.supabase.cli.project"}}|{{json .HostConfig.PortBindings}}';
  const actual = dock(["inspect", "--format", format, container(env, service)]).toString().trim();
  assert.equal(actual, `${env.project}|{"${internal}/tcp":[{"HostIp":"127.0.0.1","HostPort":"${port}"}]}`);
}

function sql(env, query) {
  return dock(["exec", container(env), "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin",
    "-d", "postgres", "-c", query]).toString().trim();
}

function fingerprint(env, table) {
  return sql(env, `select count(*), md5(coalesce(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text), '')) from ${table} t`);
}

function client(env, key) {
  assert.ok(key, "fixture credential configured");
  return createClient(`http://127.0.0.1:${env.port}`, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function readBytes(storage, objectKey) {
  const response = await storage.download(objectKey);
  assert.equal(response.error?.name, undefined, "synthetic Storage object is present");
  return Buffer.from(await response.data.arrayBuffer());
}

async function login(account) {
  const sdk = client(target, process.env.OLH_STAGE33_RESTORE_PUBLIC_KEY);
  const { data, error } = await sdk.auth.signInWithPassword({ email: account.email, password: account.password });
  assert.equal(error?.name, undefined, "restored Auth password works");
  assert.ok(data.session);
  assert.equal(data.user.id, account.id, "retained Auth UID");
  const sid = JSON.parse(Buffer.from(data.session.access_token.split(".")[1], "base64url").toString()).session_id;
  assert.match(account.id, uuid);
  assert.match(sid, uuid);
  return { sdk, sid, id: account.id };
}

export async function verifyAttachmentRestore({ owner, recipient, id, recordId, objectKey, image }) {
  for (const env of [source, target]) {
    verifyIdentity(env, "db", "5432", env.port + 1);
    verifyIdentity(env, "kong", "8000", env.port);
  }
  assert.match(id, uuid);
  assert.match(recordId, uuid);
  assert.match(objectKey, /^[0-9a-f]{32}\/[0-9a-f]{32}$/);
  for (const table of [...tables, "storage.objects"]) {
    assert.equal(sql(target, `select count(*) from ${table}`), "0", `fresh destination ${table}`);
  }

  const input = client(source, source.secret).storage.from(bucket);
  const output = client(target, target.secret).storage.from(bucket);
  const bytes = await readBytes(input, objectKey);
  const sha = sha256(bytes);
  assert.equal(sha, sha256(image), "source object's uploaded bytes");
  const archive = dock(["exec", container(source), "pg_dump", "-U", "supabase_admin", "-d", "postgres",
    "--format=custom", "--data-only", ...tables.flatMap(table => ["--table", table])]);
  assert.equal(archive.subarray(0, 5).toString(), "PGDMP");
  dock(["exec", "-i", container(target), "pg_restore", "-U", "supabase_admin", "-d", "postgres",
    "--data-only", "--disable-triggers", "--single-transaction", "--exit-on-error"], archive);
  for (const table of tables) assert.equal(fingerprint(target, table), fingerprint(source, table), `restored ${table}`);

  const upload = await output.upload(objectKey, bytes, { contentType: "image/png", cacheControl: "no-store", upsert: false });
  assert.equal(upload.error?.name, undefined, "restored bytes via Storage API");
  assert.equal(sha256(await readBytes(output, objectKey)), sha, "restored Storage SHA-256");
  assert.equal(sql(target, "select count(*) from storage.objects"), "1");
  assert.equal(sql(target, `select a.byte_size, a.sha256 from public.health_attachments a
    join public.health_records r on (r.id, r.owner_user_id) = (a.record_id, a.owner_user_id)
    join auth.users u on u.id = a.owner_user_id
    join public.sleep_details s on s.record_id = r.id
    join storage.objects o on (o.bucket_id, o.name) = (a.bucket, a.object_key)
    join storage.buckets b on b.id = o.bucket_id and not b.public
    where a.id = '${id}' and r.id = '${recordId}' and a.status = 'ready'`), `${bytes.byteLength}|${sha}`);

  const a = await login(owner);
  const b = await login(recipient);
  async function canRead(actor, expected) {
    const response = await actor.sdk.from("health_attachments").select("id").eq("id", id);
    assert.equal(response.error, null, "authenticated attachment metadata request");
    assert.deepEqual(response.data.map(row => row.id), expected ? [id] : []);
    assert.equal(sql(target, `set role olh_attachment_proxy; select count(*) from
      olh_private.attachment_resolve('${actor.id}', '${actor.sid}', '${id}')`), expected ? "1" : "0");
    const direct = await actor.sdk.storage.from(bucket).download(objectKey);
    assert.ok(direct.error && !direct.data, "no direct access under user credentials");
  }
  await canRead(a, true);
  await canRead(b, false);
  const granted = await a.sdk.rpc("olh_share_record", { p_record: recordId });
  assert.ok(granted.data && !granted.error, "sharing still works in the restore");
  await canRead(b, true);
  assert.equal((await a.sdk.rpc("olh_revoke_share", { p_grant: granted.data })).error, null);
  await canRead(b, false);
  return { check: "Independent local attachment restore", tables: tables.length, objects: 1,
    bytes: bytes.byteLength, sha256: sha, auth: "2 retained UIDs", authorization: "owner, sharing, revoke, native denial" };
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const docker = process.env.OLH_STAGE29_DOCKER ?? "docker";
const source = { project: "olh_stage34_local", port: 39981, storage: process.env.OLH_ATTACHMENT_STORAGE_KEY,
  publicKey: process.env.OLH_SUPABASE_PUBLISHABLE_KEY };
const target = { project: "olh_stage34_restore", port: 39991, storage: process.env.OLH_STAGE34_RESTORE_STORAGE_KEY,
  publicKey: process.env.OLH_STAGE34_RESTORE_PUBLIC_KEY };
const bucket = "olh-private-attachments";
const schemas = ["public", "olh_private", "auth", "storage", "supabase_migrations"];
const preservedAuth = ["users", "identities", "mfa_factors"];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const database = env => `supabase_db_${env.project}`;
const objectKey = /^[a-f0-9]{32}\/[a-f0-9]{32}$/;
const syntheticEmail = /^(?:audit-[a-f0-9]{12}-(?:chrome|webkit)-(?:a|b|invite)|st30-[a-f0-9]{10}-[a-z]+)@example\.com$/;

function dock(args, input) {
  try {
    return execFileSync(docker, ["--context", "desktop-linux", ...args], {
      input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    const tool = args.find(arg => ["pg_dump", "pg_dumpall", "pg_restore", "psql"].includes(arg));
    throw new Error(`Isolated Docker ${tool ?? args[0]} failed with exit ${error.status ?? "unknown"}.`);
  }
}

function verifyTarget(env) {
  const layout = '{{index .Config.Labels "com.supabase.cli.project"}}|{{json .HostConfig.PortBindings}}';
  for (const [part, internal, port] of [["db", 5432, env.port + 1], ["kong", 8000, env.port]]) {
    const actual = dock(["inspect", "--format", layout, `supabase_${part}_${env.project}`]).toString().trim();
    assert.equal(actual, `${env.project}|{"${internal}/tcp":[{"HostIp":"127.0.0.1","HostPort":"${port}"}]}`);
  }
}

function sql(env, statement) {
  return dock(["exec", database(env), "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin",
    "-d", "postgres", "-c", statement]).toString().trim();
}

function archive(env, args) {
  return dock(["exec", database(env), "pg_dump", "-U", "supabase_admin", "-d", "postgres", ...args]);
}

function appCatalog(env) {
  return archive(env, ["--schema-only", "--schema=public", "--schema=olh_private"]).toString()
    .replace(/^\\(?:un)?restrict .*$/gm, "").trim();
}

function profileRows(env, table) {
  return sql(env, `select count(*), md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by to_jsonb(t)::text),'')) from ${table} t`);
}

function sdk(env, key) {
  assert.ok(key, "configured local fixture key");
  return createClient(`http://127.0.0.1:${env.port}`, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function bytesOf(storage, key) {
  const response = await storage.download(key);
  assert.ok(!response.error && response.data, "synthetic object download works");
  return Buffer.from(await response.data.arrayBuffer());
}

async function restoreArchive(dump, toc) {
  const files = toc.split(/\r?\n/).filter(line => {
    const match = /^\d+; \d+ \d+ (?:TABLE DATA|SEQUENCE SET) (\w+) (\w+) /.exec(line);
    if (!match) return false;
    const [, schema, name] = match;
    return ["public", "olh_private"].includes(schema) || (schema === "auth" && preservedAuth.includes(name));
  });
  const tables = files.flatMap(line => {
    const table = / TABLE DATA (\w+) (\w+) /.exec(line);
    return table ? [`${table[1]}.${table[2]}`] : [];
  });
  assert.ok(tables.length >= 13 && tables.includes("public.health_attachments"), "critical application and identity tables are in the dump");
  for (const table of tables) assert.equal(sql(target, `select count(*) from ${table}`), "0", `empty restore table ${table}`);
  const list = "/tmp/olh-stage34-restore.toc";
  dock(["exec", "-i", database(target), "sh", "-c", `umask 077; set -C; cat > ${list}`], files.join("\n") + "\n");
  try {
    dock(["exec", "-i", database(target), "pg_restore", "-U", "supabase_admin", "-d", "postgres", "--data-only",
      "--disable-triggers", "--single-transaction", "--exit-on-error", "--use-list=" + list], dump);
  } finally {
    dock(["exec", database(target), "rm", "-f", list]);
  }
  for (const table of tables) assert.equal(profileRows(target, table), profileRows(source, table), `restored ${table}`);
  assert.equal(sql(target, "select count(*) from auth.sessions"), "0", "restore requires new login");
  return tables.map(table => ({ table, rows: Number(profileRows(target, table).split("|")[0]) }));
}

async function verifyAccess() {
  const nonce = process.env.OLH_STAGE34_FIXTURE_ID;
  const password = process.env.OLH_STAGE34_FIXTURE_PASSWORD;
  assert.match(nonce ?? "", /^[0-9a-f]{12}$/);
  const clients = [];
  for (const role of ["a", "b"]) {
    const email = `audit-${nonce}-chrome-${role}@example.com`;
    const expectedUid = sql(source, `select id from auth.users where email='${email}'`);
    assert.match(expectedUid, /^[0-9a-f-]{36}$/);
    const client = sdk(target, target.publicKey);
    const response = await client.auth.signInWithPassword({ email, password: role === "a" ? password : password + "X" });
    assert.equal(response.error?.name, undefined, "restored account signs in");
    assert.equal(response.data.user.id, expectedUid, "restored local user retains UID");
    clients.push(client);
  }
  const [a, b] = clients;
  const own = await a.from("health_attachments").select("id,record_id").single();
  assert.ok(own.data && !own.error);
  const verifyRecipient = async allowed => {
    const result = await b.from("health_attachments").select("id").eq("id", own.data.id);
    assert.equal(result.error, null);
    assert.deepEqual(result.data.map(row => row.id), allowed ? [own.data.id] : []);
  };
  await verifyRecipient(false);
  const grant = await a.rpc("olh_share_record", { p_record: own.data.record_id });
  assert.ok(grant.data && !grant.error);
  await verifyRecipient(true);
  assert.equal((await b.rpc("olh_remove_record", { p_record: own.data.record_id })).status, 404);
  assert.equal((await a.rpc("olh_revoke_share", { p_grant: grant.data })).error, null);
  await verifyRecipient(false);
}

try {
  for (const env of [source, target]) verifyTarget(env);
  const emails = JSON.parse(sql(source, "select coalesce(json_agg(email),'[]') from auth.users"));
  assert.ok(emails.length >= 2 && emails.every(email => syntheticEmail.test(email)), "source contains only stage test fixtures");
  assert.equal(sql(source, "select string_agg(id,',') from storage.buckets"), bucket);
  assert.equal(sql(target, "select id from storage.buckets where not public"), bucket);
  assert.equal(sql(target, "select count(*) from storage.objects"), "0");
  assert.equal(appCatalog(target), appCatalog(source), "application definitions, constraints and grants match");
  const policies = "select coalesce(json_agg(p order by schemaname,tablename,policyname),'[]') from pg_policies p where schemaname='storage'";
  assert.equal(sql(target, policies), sql(source, policies), "Storage policies match");
  const migrationVersions = "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations";
  assert.equal(sql(target, migrationVersions), sql(source, migrationVersions), "migration versions match");

  const evidence = await realpath(new URL("../../", import.meta.url));
  const folder = join(evidence, `stage34-synthetic-backup-${new Date().toISOString().replace(/[^0-9]/g, "")}`);
  await mkdir(folder);
  const files = new Map();
  async function save(name, bytes) {
    const path = join(folder, name);
    await writeFile(path, bytes, { flag: "wx" });
    files.set(name, sha256(await readFile(path)));
  }
  const dump = archive(source, ["--format=custom", ...schemas.map(schema => `--schema=${schema}`)]);
  const toc = dock(["exec", "-i", database(source), "pg_restore", "--list"], dump).toString();
  await save("database.dump", dump);
  await save("database.toc.txt", toc);
  const roles = dock(["exec", database(source), "pg_dumpall", "-U", "supabase_admin", "--roles-only", "--no-role-passwords"]);
  await save("roles.sql", roles);
  const tables = await restoreArchive(await readFile(join(folder, "database.dump")), toc);
  const rows = JSON.parse(sql(source, `select coalesce(json_agg(a order by a.object_key),'[]') from
    (select a.object_key,a.mime,a.byte_size,a.sha256 from public.health_attachments a where a.status='ready') a`));
  assert.ok(rows.length && rows.every(row => objectKey.test(row.object_key)), "valid attachment inventory");
  assert.equal(Number(sql(source, "select count(*) from storage.objects")), rows.length, "every stored object is linked to a ready attachment");
  const input = sdk(source, source.storage).storage.from(bucket);
  const output = sdk(target, target.storage).storage.from(bucket);
  const manifest = [];
  for (const [index, row] of rows.entries()) {
    const data = await bytesOf(input, row.object_key);
    assert.equal(data.byteLength, row.byte_size);
    assert.equal(sha256(data), row.sha256);
    const name = `object-${index + 1}.bin`;
    await save(name, data);
    const uploaded = await output.upload(row.object_key, await readFile(join(folder, name)),
      { contentType: row.mime, cacheControl: "no-store", upsert: false });
    assert.equal(uploaded.error?.name, undefined, "restored private object");
    assert.equal(sha256(await bytesOf(output, row.object_key)), row.sha256);
    manifest.push({ ...row, backupFile: name });
  }
  const objectInventory = `select coalesce(json_agg(o order by o.name),'[]') from
    (select bucket_id,name,metadata->>'size' as bytes,metadata->>'mimetype' as mime from storage.objects) o`;
  assert.equal(sql(target, objectInventory), sql(source, objectInventory), "Storage bucket, name, size and MIME match");
  await save("inventory.json", JSON.stringify({ schemas, tables, bucket, objects: manifest }, null, 2));
  await writeFile(join(folder, "SHA256SUMS.txt"), [...files].map(([name, sha]) => `${sha}  ${name}`).join("\n") + "\n",
    { flag: "wx" });
  for (const [name, sha] of files) assert.equal(sha256(await readFile(join(folder, name))), sha);
  await verifyAccess();
  console.log(JSON.stringify({ status: "PASS", archiveDirectory: folder, archivedSchemas: schemas.length, tables,
    storageObjects: manifest.length, storageBytes: manifest.reduce((total, row) => total + row.byte_size, 0),
    sha256Files: files.size, roles: "archived with passwords excluded", auth: "two retained local UIDs and new sessions",
    permissions: "owner/recipient isolation, restored share, denied write, revocation" }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ status: "FAIL", reason: error.message }, null, 2));
  process.exitCode = 1;
}

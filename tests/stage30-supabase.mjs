import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import sharp from "sharp";
import { emailProof } from "./helpers/stage29-mail.mjs";
import { syntheticPdf } from "./helpers/stage30-files.mjs";

const stage = [34, 33, 31].find(value => process.argv.includes(`--stage${value}`)) ?? 30;
const port = ({ 30: 39931, 31: 39941, 33: 39961, 34: 39981 })[stage];
const api = `http://127.0.0.1:${port}`;
const site = `http://127.0.0.1:${port + 2}`;
const bucket = "olh-private-attachments";
const project = `olh_stage${stage}_local`;
const key = process.env.OLH_SUPABASE_PUBLISHABLE_KEY;
const docker = process.env.OLH_STAGE29_DOCKER ?? "docker";
const nonce = randomBytes(5).toString("hex");
const password = randomBytes(24).toString("base64url") + "!7x";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const outcomes = [];

function dock(...args) {
  return execFileSync(docker, ["--context", "desktop-linux", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function sql(statement) {
  return dock("exec", `supabase_db_${project}`, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-c", statement);
}

function assertContainer(service, internal, port) {
  const output = dock("inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}|{{json .HostConfig.PortBindings}}', `supabase_${service}_${project}`);
  const [label, info] = output.split("|");
  assert.equal(label, project, "stage 30 Docker identity");
  if (port) assert.deepEqual(JSON.parse(info)[internal], [{ HostIp: "127.0.0.1", HostPort: port }]);
}

async function newAccount(label) {
  const email = `st30-${nonce}-${label}@example.com`;
  const jar = new Map();
  const client = createServerClient(api, key, {
    cookieOptions: { name: "olh-auth-token" },
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: values => { for (const { name, value } of values) jar.set(name, value); } },
  });
  assert.ifError((await client.auth.signUp({ email, password })).error);
  const confirmed = await client.auth.verifyOtp({ type: "signup", token_hash: await emailProof(email, "signup", stage) });
  assert.ifError(confirmed.error);
  const loggedIn = await client.auth.signInWithPassword({ email, password });
  assert.ifError(loggedIn.error);
  const session = loggedIn.data.session;
  assert.ok(session?.access_token && uuid.test(session.user.id), "real Auth session");
  return { client, email, id: session.user.id, token: session.access_token,
    cookie: () => [...jar].filter(([,value]) => value).map(([name,value]) => name + "=" + value).join("; ") };
}

function call(path, actor, init = {}) {
  return fetch(site + "/api/health" + path, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(24000), ...init,
    headers: { Origin: site, ...(actor ? { Cookie: actor.cookie() } : {}), ...init.headers } });
}

function native(path, actor, init = {}) {
  return fetch(api + path, { redirect: "error", signal: AbortSignal.timeout(10000), ...init,
    headers: { apikey: key, Authorization: `Bearer ${actor?.token ?? key}`, ...init.headers } });
}

function expect(response, status, label) {
  assert.equal(response.status, status, label);
  return response;
}

function denied(response, label) {
  assert.ok([400,401,403,404].includes(response.status), `${label} rejects with ${response.status}`);
  return response;
}

function report(name, ...responses) {
  outcomes.push({ name, status: "PASS", http: responses.map(response => response.status) });
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function rpc(actor, name, data) {
  const result = await actor.client.rpc("olh_" + name, data);
  assert.equal(result.error, null, "application RPC " + name);
  return result.data;
}

const save = (actor, title) => rpc(actor, "save_record", { p_id: null, p_kind: "note", p_title: title, p_notes: "", p_recorded_on: "2026-11-24" });
const upload = (actor, record, data, mime, name) => call(`/records/${record}/attachments`, actor, {
  method: "POST", body: data, headers: { "Content-Type": mime, "X-OLH-File-Name": encodeURIComponent(name) },
});
const access = (id, actor, use) => call(`/attachments/${id}/access?use=${use}`, actor, { method: "POST" });
const read = (id, actor, ticket, use, method = "GET", headers = {}) => call(`/attachments/${id}/content?use=${use}`, actor, {
  method, headers: { "X-OLH-Attachment-Ticket": ticket ?? "", ...headers },
});
const remove = (id, actor) => call(`/attachments/${id}`, actor, { method: "DELETE" });

async function ticket(id, actor, use) {
  return (await expect(await access(id, actor, use), 200, "application issues access").json()).ticket;
}

function noStore(response) {
  assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
  assert.equal(response.headers.get("cdn-cache-control"), "private, no-store");
  assert.equal(response.headers.get("vercel-cdn-cache-control"), "private, no-store");
  assert.equal(response.headers.get("etag"), null);
}

async function run() {
  assert.ok(key, "local publishable credential required");
  assertContainer("db", "5432/tcp", String(port + 1));
  assertContainer("kong", "8000/tcp", String(port));
  assertContainer("storage");
  assert.equal(sql("select not public and file_size_limit=3145728 and array_length(allowed_mime_types,1)=4 from storage.buckets where id='olh-private-attachments'"), "t");
  assert.equal(sql("select relrowsecurity and relforcerowsecurity from pg_class where oid='public.health_attachments'::regclass"), "t");
  assert.equal(sql("select count(*) from pg_policies where policyname in ('olh_closed_object_api','olh_closed_bucket_api') and permissive='RESTRICTIVE'"), "2");
  assert.equal(sql("select has_function_privilege('authenticated','olh_private.attachment_resolve(uuid,uuid,uuid)','EXECUTE') or has_table_privilege('olh_stage30_web','public.health_attachments','SELECT') or has_table_privilege('olh_stage30_web','storage.objects','SELECT')"), "f");
  report("Private bucket limits, forced metadata RLS, storage guards and least-privilege SQL role");

  const a = await newAccount("a"), b = await newAccount("b"), c = await newAccount("c"), d = await newAccount("d");
  const aRecord = await save(a, "Synthetic Stage 30 record");
  const privateRecord = await save(a, "Separate synthetic private record");
  const code = await rpc(a, "create_invitation", { p_email: b.email });
  await rpc(b, "respond_invitation", { p_code: code, p_accept: true });
  const otherCode = await rpc(c, "create_invitation", { p_email: d.email });
  await rpc(d, "respond_invitation", { p_code: otherCode, p_accept: true });
  const pixels = Buffer.from([30, 49, 132, 81, 120, 200, 60, 80, 120, 26, 92, 81]);
  const image = () => sharp(pixels, { raw: { width: 2, height: 2, channels: 3 } });
  const fixtures = [
    { name: "synthetic.png", mime: "image/png", data: await image().png().toBuffer() },
    { name: "synthetic.jpg", mime: "image/jpeg", data: await image().jpeg().toBuffer() },
    { name: "synthetic.webp", mime: "image/webp", data: await image().webp().toBuffer() },
    { name: "synthetic.pdf", mime: "application/pdf", data: syntheticPdf() },
  ];
  for (const fixture of fixtures) {
    const response = expect(await upload(a, aRecord, fixture.data, fixture.mime, fixture.name), 201, "owns upload " + fixture.mime);
    noStore(response);
    const receipt = await response.json();
    assert.deepEqual(Object.keys(receipt), ["id"]);
    assert.ok(uuid.test(receipt.id));
    fixture.id = receipt.id;
    const bytes = await expect(await read(receipt.id, a, await ticket(receipt.id, a, "preview"), "preview"), 200, "owner preview");
    assert.equal(sha(Buffer.from(await bytes.arrayBuffer())), sha(fixture.data));
  }
  const duplicateName = await expect(await upload(a, privateRecord, fixtures[0].data, fixtures[0].mime, fixtures[0].name), 201, "same name distinct object").json();
  const file = fixtures[0];
  const object = sql(`select object_key from public.health_attachments where id='${file.id}'`);
  assert.ok(/^[0-9a-f]{32}\/[0-9a-f]{32}$/.test(object), "random object key");
  assert.notEqual(object, sql(`select object_key from public.health_attachments where id='${duplicateName.id}'`));
  report("A owner uploads all four formats; exact byte hashes and independent keys for duplicate names");

  const before = expect(await access(file.id, b, "preview"), 404, "pair alone is denied");
  const beforeRest = expect(await native(`/rest/v1/health_attachments?select=id&id=eq.${file.id}`, b), 200, "metadata RLS before sharing");
  assert.deepEqual(await beforeRest.json(), []);
  report("B private object and metadata denied before share", before, beforeRest);
  let grant = await rpc(a, "share_record", { p_record: aRecord });
  const previewTicket = await ticket(file.id, b, "preview");
  const downloadTicket = await ticket(file.id, b, "download");
  const preview = expect(await read(file.id, b, previewTicket, "preview"), 200, "shared preview");
  const download = expect(await read(file.id, b, downloadTicket, "download"), 200, "shared download");
  assert.match(download.headers.get("content-disposition"), /^attachment/);
  for (const response of [preview, download]) {
    noStore(response);
    assert.equal(sha(Buffer.from(await response.arrayBuffer())), sha(file.data));
  }
  const partial = expect(await read(file.id, b, previewTicket, "preview", "GET", { Range: "bytes=1-8" }), 206, "shared range");
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), file.data.subarray(1, 9));
  const head = expect(await read(file.id, b, previewTicket, "preview", "HEAD"), 200, "shared HEAD");
  if (head.headers.has("content-length")) assert.equal(head.headers.get("content-length"), String(file.data.length));
  assert.equal(head.headers.get("content-type"), file.mime);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.deepEqual(await expect(await native(`/rest/v1/health_attachments?select=id&id=eq.${file.id}`, b), 200, "shared metadata").json(), [{ id: file.id }]);
  expect(await access(duplicateName.id, b, "preview"), 404, "only one record's attached files");
  report("C recipient previews and downloads exact bytes, HEAD and Range authorized", preview, download, partial, head);

  const deletion = expect(await remove(file.id, b), 404, "recipient delete denied");
  const modify = await call(`/attachments/${file.id}`, b, { method: "PATCH", body: "{}", headers: { "Content-Type": "application/json" } });
  expect(modify, 405, "no attachment modify route");
  const uploadOther = expect(await upload(b, aRecord, file.data, file.mime, "other.png"), 404, "recipient upload denied");
  const metadataWrite = expect(await native(`/rest/v1/health_attachments?id=eq.${file.id}`, b, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file_name: "denied" }),
  }), 403, "direct metadata update denied");
  report("D and E recipient cannot delete, modify, upload or write metadata", deletion, modify, uploadOther, metadataWrite);

  const storage = "/storage/v1";
  const directReads = [];
  for (const user of [a, b, null]) {
    for (const [path, init] of [
      [`${storage}/object/authenticated/${bucket}/${object}`, {}],
      [`${storage}/object/authenticated/${bucket}/${object}`, { method: "HEAD" }],
      [`${storage}/object/public/${bucket}/${object}`, {}],
      [`${storage}/render/image/authenticated/${bucket}/${object}`, {}],
      [`${storage}/object/sign/${bucket}/${object}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"expiresIn":60}' }],
    ]) directReads.push(denied(await native(path, user, init), "native object access"));
    const listing = await native(`${storage}/object/list/${bucket}`, user, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: '{"prefix":""}',
    });
    if (listing.status === 200) assert.deepEqual(await listing.json(), []);
    else denied(listing, "native object list");
  }
  report("F native download, HEAD, public path, image transformation, listing and signing denied", ...directReads);
  for (const user of [b, null]) {
    denied(await native(`${storage}/s3/${bucket}/${object}`, user), "alternate S3 transport blocked");
  }

  await rpc(a, "revoke_share", { p_grant: grant });
  const revokedPreview = expect(await read(file.id, b, previewTicket, "preview", "GET", { "If-None-Match": '"old"', Range: "bytes=0-7" }), 404, "revoked cached or partial read");
  const revokedDownload = expect(await read(file.id, b, downloadTicket, "download"), 404, "revoked download");
  const revokedHead = expect(await read(file.id, b, previewTicket, "preview", "HEAD"), 404, "revoked HEAD");
  for (const response of [revokedPreview, revokedDownload, revokedHead]) {
    noStore(response);
    assert.equal(response.headers.get("content-disposition"), null);
    assert.equal(response.headers.get("content-range"), null);
  }
  expect(await access(file.id, b, "preview"), 404, "cannot mint after revoke");
  assert.deepEqual(await expect(await native(`/rest/v1/health_attachments?select=id&id=eq.${file.id}`, b), 200, "revoked metadata").json(), []);
  grant = await rpc(a, "share_record", { p_record: aRecord });
  expect(await read(file.id, b, previewTicket, "preview"), 404, "regrant must not revive earlier token");
  expect(await read(file.id, b, await ticket(file.id, b, "preview"), "preview"), 200, "new grant works only with new ticket");
  report("G and H revoke blocks old preview/download/HEAD/Range, and new grant does not revive tickets", revokedPreview, revokedDownload, revokedHead);

  const outsider = expect(await access(file.id, c, "preview"), 404, "other pair denied");
  const outsiderTicket = expect(await read(file.id, c, previewTicket, "preview"), 404, "other session and pair denied");
  const anonymous = expect(await access(file.id, null, "preview"), 401, "anonymous denied");
  const fake = expect(await read(randomUUID(), a, await ticket(file.id, a, "preview"), "preview"), 404, "ticket cannot change object");
  const forgedPath = expect(await read(file.id, b, "bad-ticket", "preview", "GET", { "X-OLH-Object-Key": object }), 404, "caller-provided path is not accepted");
  const changedUse = expect(await read(file.id, a, await ticket(file.id, a, "preview"), "download"), 404, "ticket use is fixed");
  report("I J K other pair, anonymous, wrong ID, wrong path and wrong purpose denied", outsider, outsiderTicket, anonymous, fake, forgedPath, changedUse);

  const ownerTicket = await ticket(file.id, a, "download");
  const deleted = expect(await remove(file.id, a), 204, "owner delete");
  expect(await remove(file.id, a), 204, "owner delete retry");
  const oldContent = expect(await read(file.id, a, ownerTicket, "download"), 404, "deleted object cannot use old ticket");
  const oldNative = denied(await native(`${storage}/object/authenticated/${bucket}/${object}`, a), "deleted object native path");
  assert.equal(sql(`select count(*) from storage.objects where bucket_id='olh-private-attachments' and name='${object}'`), "0");
  assert.equal(sql(`select status from public.health_attachments where id='${file.id}'`), "deleted");
  report("L owner deletion is idempotent, old application and Storage paths denied", deleted, oldContent, oldNative);

  const wrongMime = expect(await upload(a, aRecord, file.data, "text/html", "rejected.html"), 415, "unsupported MIME");
  const spoofed = expect(await upload(a, aRecord, Buffer.from("fictional, no image"), "image/png", "malformed.png"), 415, "sniff and decode");
  const oversized = expect(await upload(a, aRecord, Buffer.alloc(3 * 1024 * 1024 + 1), "image/png", "large.png"), 413, "byte limit");
  const unsafeName = expect(await upload(a, aRecord, file.data, "image/png", "../bad.png"), 400, "path-like file name");
  report("M MIME, invalid content, excessive size and path-like filename rejected", wrongMime, spoofed, oversized, unsafeName);

  const sid = JSON.parse(Buffer.from(a.token.split(".")[1], "base64url").toString()).session_id;
  assert.ok(uuid.test(sid), "fixture session");
  const expiringFile = fixtures[1];
  const validBefore = await ticket(expiringFile.id, a, "preview");
  assert.equal(sql(`update auth.sessions set not_after=now()-interval '1 minute' where id='${sid}' and user_id='${a.id}' returning 1`), "1");
  const expired = expect(await read(expiringFile.id, a, validBefore, "preview"), 401, "expired session denied before bytes");
  report("N session expiry denies an otherwise valid application ticket", expired);

  const nativeWrite = denied(await native(`${storage}/object/${bucket}/${object}`, b, {
    method: "POST", headers: { "Content-Type": "image/png" }, body: file.data,
  }), "ordinary Storage upload");
  const remainingObject = sql(`select object_key from public.health_attachments where id='${expiringFile.id}'`);
  assert.ok(/^[0-9a-f]{32}\/[0-9a-f]{32}$/.test(remainingObject));
  const nativeDelete = await native(`${storage}/object/${bucket}`, b, {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [remainingObject] }),
  });
  if (nativeDelete.status === 200) assert.deepEqual(await nativeDelete.json(), []);
  else denied(nativeDelete, "ordinary Storage object delete");
  assert.equal(sql(`select count(*) from storage.objects where bucket_id='olh-private-attachments' and name='${remainingObject}'`), "1");
  const bucketAdmin = denied(await native(`${storage}/bucket/${bucket}`, b, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"public":true}',
  }), "ordinary Storage bucket administration");
  const keyQuery = expect(await native(`/rest/v1/health_attachments?select=object_key&id=eq.${expiringFile.id}`, b), 403, "object key is not granted");
  report("O direct upload, object delete, bucket administration and raw key access denied", nativeWrite, nativeDelete, bucketAdmin, keyQuery);

  // An operator-only failure fixture raises immediately before the final ready state.
  // It matches only this run's synthetic filename. It verifies cleanup with real Storage.
  const fails = `qa-cleanup-${nonce}.png`;
  sql(`create function olh_private.qa30_fail_ready() returns trigger language plpgsql set search_path=pg_catalog as $body$ begin if new.status='ready' and new.file_name='${fails}' then raise exception 'Synthetic finalize failure'; end if; return new; end $body$; create trigger qa30_fail_ready before update of status on public.health_attachments for each row execute function olh_private.qa30_fail_ready();`);
  try {
    const bRecord = await save(b, "Synthetic failure recovery record");
    const failed = expect(await upload(b,bRecord,file.data,file.mime,fails), 503, "forced post-Storage finalize failure");
    assert.equal(sql(`select status from public.health_attachments where file_name='${fails}' and owner_user_id='${b.id}'`), "deleted");
    assert.equal(sql(`select count(*) from storage.objects o join public.health_attachments a on a.object_key=o.name and a.bucket=o.bucket_id where a.file_name='${fails}'`), "0");
    report("Real file uploaded, database finalization deliberately failed, object cleaned and row tombstoned", failed);
  } finally {
    sql("drop trigger qa30_fail_ready on public.health_attachments; drop function olh_private.qa30_fail_ready()");
  }

  const bRecord = await save(b, "Synthetic record with cleanup");
  const bUpload = await expect(await upload(b,bRecord,file.data,file.mime,"owner-cleanup.png"), 201, "parent cleanup fixture").json();
  const bTicket = await ticket(bUpload.id,b,"download");
  await rpc(b,"remove_record", { p_record: bRecord });
  const closed = expect(await read(bUpload.id,b,bTicket,"download"), 404, "parent deletion hides attachment");
  const reconciled = expect(await call("/attachments/reconcile", b, { method: "POST" }), 204, "authenticated owner reconciles bytes");
  assert.equal(sql(`select status from public.health_attachments where id='${bUpload.id}'`), "deleted");
  report("Parent record deletion hides attachment and owner reconciliation verifies physical cleanup", closed, reconciled);
}

try {
  await run();
  console.log(JSON.stringify({ status: "PASS", checks: outcomes.length, db: sql("show server_version"), report: outcomes }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ status: "FAIL", completed: outcomes, reason: error.message }, null, 2));
  process.exitCode = 1;
}

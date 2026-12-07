import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { emailProof } from "./helpers/stage29-mail.mjs";

const stage = [34, 31, 30].find(value => process.argv.includes(`--stage${value}`)) ?? 29;
const port = ({29:39921, 30:39931, 31:39941, 34:39981})[stage];
const api = `http://127.0.0.1:${port}`;
const project = `olh_stage${stage}_local`;
const database = `supabase_db_${project}`;
const key = process.env.OLH_STAGE29_ANON_KEY;
const docker = process.env.OLH_STAGE29_DOCKER ?? "docker";
const nonce = randomBytes(5).toString("hex");
const password = randomBytes(24).toString("base64url") + "!1x";
const report = [];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function dock(...args) {
  return execFileSync(docker, ["--context", "desktop-linux", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function sql(statement) {
  return dock("exec", database, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-c", statement);
}

function verifyBinding(container, target, port) {
  const binding = dock("inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}|{{json .HostConfig.PortBindings}}', container);
  const [label, raw] = binding.split("|");
  assert.equal(label, project);
  assert.deepEqual(JSON.parse(raw)[target], [{ HostIp: "127.0.0.1", HostPort: port }]);
}

async function request(path, { token, method = "GET", body } = {}) {
  const response = await fetch(api + path, { method, redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { apikey: key, Authorization: `Bearer ${token ?? key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.text();
  return { status: response.status, data: data ? JSON.parse(data) : null };
}

function equalStatus(result, status, name) {
  const code = /^[A-Za-z0-9_]{1,60}$/.test(result.data?.code ?? "") ? result.data.code : undefined;
  assert.equal(result.status, status, `${name}${code ? " · " + code : ""}`);
  return result.data;
}

function ok(name, ...requests) {
  report.push({ name, status: "PASS", http: requests.map(request => request.status) });
}

function auth(path, body, token) {
  return request("/auth/v1/" + path, { method: "POST", body, token });
}

function rows(table, user, filter = "") {
  return request("/rest/v1/" + table + "?select=*" + filter, { token: user?.access_token });
}

function rpc(name, user, body = {}) {
  return request("/rest/v1/rpc/olh_" + name, { method: "POST", token: user?.access_token, body });
}

const email = label => `s29-${nonce}-${label}@example.com`;

async function signIn(address, secret = password) {
  const session = equalStatus(await auth("token?grant_type=password", { email: address, password: secret }), 200, "password login");
  assert.ok(session.access_token && uuid.test(session.user.id), "verified Auth session");
  return session;
}

async function signup(label) {
  const address = email(label);
  const registered = await auth("signup", { email: address, password });
  const data = equalStatus(registered, 200, "Auth signup");
  assert.ok(!data.access_token, "unconfirmed account receives no token");
  if (label === "a") equalStatus(await auth("token?grant_type=password", { email: address, password }), 400, "unconfirmed account login");
  const proof = await emailProof(address, "signup", stage);
  const confirmed = await auth("verify", { type: "signup", token_hash: proof });
  const verified = equalStatus(confirmed, 200, "verify signup proof");
  assert.ok(verified.user.email_confirmed_at, "email confirmed");
  equalStatus(await auth("logout?scope=local", {}, verified.access_token), 204, "close confirmation session");
  const session = await signIn(address);
  const owner = await rows("profiles", session);
  assert.deepEqual(equalStatus(owner, 200, "one own profile").map(profile => profile.user_id), [session.user.id]);
  return session;
}

const create = (user, title) => rpc("save_record", user, {
  p_id: null, p_kind: "sleep", p_title: title, p_notes: "Synthetic QA fixture", p_recorded_on: "2026-11-24",
});
const invite = (user, target) => rpc("create_invitation", user, { p_email: email(target) });
const respond = (user, code, accept = true) => rpc("respond_invitation", user, { p_code: code, p_accept: accept });
const record = (user, id) => rows("health_records", user, "&id=eq." + id);

async function run() {
  assert.ok(key?.startsWith("sb_publishable_") || (key && JSON.parse(Buffer.from(key.split(".")[1], "base64url")).role === "anon"),
    "the local publishable/anon key is required");
  verifyBinding(database, "5432/tcp", String(port + 1));
  verifyBinding(`supabase_kong_${project}`, "8000/tcp", String(port));
  assert.equal(sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','olh_private') and c.relname in ('profiles','pairings','pairing_invitations','health_records','record_share_grants','active_pair_members') and c.relrowsecurity and c.relforcerowsecurity"), "6", "all tables force RLS");
  assert.equal(sql("select count(*) from pg_proc p join pg_roles r on r.oid=p.proowner where (r.rolname='olh_stage29_executor' or p.oid='olh_private.verified_identity()'::regprocedure) and p.prosecdef and coalesce(p.proconfig @> array['search_path=pg_catalog'],false)"), stage >= 31 ? "14" : "13", "all privileged functions pin search_path");
  assert.equal(sql("select has_function_privilege('authenticated','olh_private.verified_identity()','EXECUTE') or has_table_privilege('olh_stage29_executor','auth.sessions','SELECT')"), "f");
  assert.equal(sql("select rolcanlogin or rolbypassrls or pg_has_role('authenticated','olh_stage29_executor','MEMBER') from pg_roles where rolname='olh_stage29_executor'"), "f"); // gitleaks:allow role name, not a credential
  ok("Catalog: six forced-RLS tables, pinned SECURITY DEFINER search paths and scoped command role");

  const anonymous = await rows("health_records");
  equalStatus(anonymous, 401, "anonymous read");
  const anonymousWrite = await create(null, "Denied anonymous fixture");
  assert.ok([401, 403, 404].includes(anonymousWrite.status), "anonymous RPC inaccessible");
  assert.equal(sql("select has_function_privilege('anon','public.olh_save_record(uuid,text,text,text,date)','EXECUTE')"), "f");
  ok("A anonymous read and write denied", anonymous, anonymousWrite);

  const a = await signup("a");
  const b = await signup("b");
  const c = await signup("c");
  const d = await signup("d");
  const e = await signup("e");
  assert.equal(new Set([a,b,c,d,e].map(session => session.user.id)).size, 5);
  ok("Auth registration, mail confirmation, independent UIDs, one owned profile each");

  const updated = await rpc("update_profile", a, { p_display_name: "Synthetic A" });
  equalStatus(updated, 204, "owner profile update");
  const id = equalStatus(await create(a, "Synthetic A shared candidate"), 200, "A creates");
  const privateId = equalStatus(await create(a, "Synthetic A private"), 200, "A creates private control");
  const bId = equalStatus(await create(b, "Synthetic B private"), 200, "B creates");
  const aList = await rows("health_records", a);
  assert.deepEqual(new Set(equalStatus(aList, 200, "A reads").map(row => row.id)), new Set([id, privateId]));
  const bBefore = await record(b, id);
  assert.deepEqual(equalStatus(bBefore, 200, "B private read"), []);
  ok("B and C own records only before sharing", aList, bBefore);

  equalStatus(await invite(a, "a"), 400, "self invitation");
  const code = equalStatus(await invite(a, "b"), 200, "issue A/B invitation");
  const wrongRecipient = await respond(e, code);
  equalStatus(wrongRecipient, 404, "different verified address");
  const concurrent = await Promise.all([respond(b, code), respond(b, code)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 404]);
  const pairId = concurrent.find(response => response.status === 200).data;
  assert.ok(uuid.test(pairId), "real pair ID");
  const codeAgain = await respond(b, code);
  equalStatus(codeAgain, 404, "consumed invitation");
  const extraInvite = equalStatus(await invite(e, "b"), 200, "a different invitation to paired B");
  const extraJoin = await respond(b, extraInvite);
  equalStatus(extraJoin, 409, "one active pair");
  assert.deepEqual(equalStatus(await rows("pairings", e), 200, "E pair scope"), []);
  assert.equal(sql(`select count(*) from olh_private.active_pair_members where pairing_id='${pairId}'`), "2");
  const pairedProfile = await rows("profiles", b, "&user_id=eq." + a.user.id);
  assert.deepEqual(equalStatus(pairedProfile, 200, "cross profile after pairing"), []);
  assert.deepEqual(equalStatus(await record(b, id), 200, "pairing alone grants nothing"), []);
  ok("J and L self, wrong recipient, third member, concurrent acceptance and replay", wrongRecipient, ...concurrent, codeAgain, extraJoin, pairedProfile);

  const grant = equalStatus(await rpc("share_record", a, { p_record: id }), 200, "owner share");
  assert.equal(equalStatus(await rpc("share_record", a, { p_record: id }), 200, "idempotent share"), grant);
  const shared = await record(b, id);
  assert.equal(equalStatus(shared, 200, "B sees the grant").at(0)?.id, id);
  assert.deepEqual(equalStatus(await record(b, privateId), 200, "only one shared record"), []);
  assert.deepEqual(equalStatus(await record(a, bId), 200, "pair member's private record"), []);
  assert.deepEqual(equalStatus(await rows("record_share_grants", b), 200, "recipient cannot read grant row"), []);
  ok("D paired B can read only the precise shared record", shared);

  const change = await rpc("save_record", b, { p_id: id, p_kind: "note", p_title: "synthetic mutation",
    p_notes: "", p_recorded_on: "2026-11-24" });
  const remove = await rpc("remove_record", b, { p_record: id });
  const reshare = await rpc("share_record", b, { p_record: id });
  for (const [result, label] of [[change, "write"], [remove, "delete"], [reshare, "reshare"]]) equalStatus(result, 404, "recipient " + label);
  const directWrite = await request("/rest/v1/health_records?id=eq." + id, { method: "PATCH", token: b.access_token, body: { title: "denied" } });
  const directDelete = await request("/rest/v1/health_records?id=eq." + id, { method: "DELETE", token: b.access_token });
  const directGrant = await request("/rest/v1/record_share_grants", { method: "POST", token: b.access_token, body: { record_id: id } });
  for (const result of [directWrite, directDelete, directGrant]) equalStatus(result, 403, "direct mutation privilege");
  assert.equal(equalStatus(await record(a, id), 200, "unchanged private control").at(0)?.title, "Synthetic A shared candidate");
  ok("E F G recipient cannot update, delete or reshare via RPC or direct table", change, remove, reshare, directWrite, directDelete, directGrant);

  const otherPair = equalStatus(await respond(d, equalStatus(await invite(c, "d"), 200, "C/D invite")), 200, "C/D accept");
  const cRecord = equalStatus(await create(c, "Synthetic C data"), 200, "C creates");
  equalStatus(await rpc("share_record", c, { p_record: cRecord }), 200, "C shares with D");
  const dRead = await record(d, cRecord);
  assert.equal(equalStatus(dRead, 200, "D sees C's share").at(0)?.id, cRecord);
  for (const [user, foreignId] of [[c,id], [d,id], [e,id], [a,cRecord], [b,cRecord]]) {
    assert.deepEqual(equalStatus(await record(user, foreignId), 200, "isolated pair"), []);
  }
  assert.notEqual(otherPair, pairId);
  ok("I independent pairs isolated in both directions", dRead);

  const revoked = await rpc("revoke_share", a, { p_grant: grant });
  equalStatus(revoked, 204, "revoke share");
  const afterRevoke = await record(b, id);
  assert.deepEqual(equalStatus(afterRevoke, 200, "fresh read after revoke"), []);
  assert.equal(equalStatus(await record(a, id), 200, "owner after revoke").at(0)?.id, id);
  ok("H fresh recipient read fails immediately after committed revocation", revoked, afterRevoke);
  const nextGrant = equalStatus(await rpc("share_record", a, { p_record: id }), 200, "regrant");
  assert.notEqual(nextGrant, grant);
  equalStatus(await rpc("end_pairing", b, { p_pairing: pairId }), 204, "unpair");
  assert.deepEqual(equalStatus(await record(b, id), 200, "unpair revokes grant"), []);
  assert.deepEqual(equalStatus(await rows("record_share_grants", a, "&revoked_at=is.null"), 200, "owner active grants after unpair"), []);
  ok("Unpair revokes regrants and retains owner's data");

  const departed = equalStatus(await invite(a, "b"), 200, "create invite to decline");
  equalStatus(await respond(b, departed, false), 200, "decline");
  equalStatus(await respond(b, departed), 404, "declined invite reuse");
  const cancelled = equalStatus(await invite(a, "b"), 200, "create invite to cancel");
  const invitations = equalStatus(await request("/rest/v1/pairing_invitations?select=id,status", { token: a.access_token }), 200, "safe invitation columns");
  const pending = invitations.find(invitation => invitation.status === "pending");
  equalStatus(await request("/rest/v1/pairing_invitations?select=code_hash", { token: a.access_token }), 403, "proof confidentiality");
  equalStatus(await rpc("cancel_invitation", b, { p_invitation: pending.id }), 404, "other cannot cancel");
  equalStatus(await rpc("cancel_invitation", a, { p_invitation: pending.id }), 204, "owner cancels");
  equalStatus(await respond(b, cancelled), 404, "cancelled invite reuse");
  const expiring = equalStatus(await invite(a, "b"), 200, "create invite to expire");
  // Change only this run's synthetic invitation with the platform fixture connection.
  assert.ok(uuid.test(a.user.id));
  assert.equal(sql(`update public.pairing_invitations set created_at=now()-interval '2 days', expires_at=now()-interval '1 day' where invited_by='${a.user.id}' and status='pending' returning 1`), "1");
  const expired = await respond(b, expiring);
  equalStatus(expired, 404, "expired invite");
  ok("K cancelled, declined and expired invitations cannot be used", expired);

  equalStatus(await auth("logout?scope=local", {}, a.access_token), 204, "logout");
  const afterLogout = await record(a, privateId);
  assert.deepEqual(equalStatus(afterLogout, 200, "old JWT denied by RLS"), []);
  const oldWrite = await create(a, "Denied fixture");
  equalStatus(oldWrite, 401, "old JWT write denied");
  equalStatus(await auth("token?grant_type=refresh_token", { refresh_token: a.refresh_token }), 400, "old refresh denied");
  assert.equal(equalStatus(await record(await signIn(email("a")), privateId), 200, "fresh login").at(0)?.id, privateId);
  ok("Auth logout invalidates old JWT DB access and refresh, fresh login restores it", afterLogout, oldWrite);

  const recovery = await auth("recover", { email: email("b") });
  equalStatus(recovery, 200, "recovery mail request");
  const reset = equalStatus(await auth("verify", { type: "recovery", token_hash: await emailProof(email("b"), "recovery", stage) }), 200, "recovery proof");
  const newPassword = password + "X";
  equalStatus(await request("/auth/v1/user", { method: "PUT", token: reset.access_token, body: { password: newPassword } }), 200, "password update");
  equalStatus(await auth("logout?scope=global", {}, reset.access_token), 204, "password reset global revoke");
  assert.deepEqual(equalStatus(await rows("profiles", b), 200, "pre-reset session denied"), []);
  equalStatus(await auth("token?grant_type=password", { email: email("b"), password }), 400, "old password denied");
  assert.equal((await signIn(email("b"), newPassword)).user.id, b.user.id);
  ok("Real recovery mail, password replacement and previous session invalidation", recovery);
}

try {
  await run();
  console.log(JSON.stringify({ server: sql("select current_setting('server_version')"), project,
    checks: report.length, status: "PASS", report }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ project, status: "FAIL", completed: report, reason: error.message }, null, 2));
  process.exitCode = 1;
}

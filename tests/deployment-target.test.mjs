import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { rootCertificates } from "node:tls";
import { test } from "node:test";
import { assertDeploymentTarget, attachmentTarget, authSiteOrigin, authSupabaseOrigin, localSupabaseOrigin } from "../src/lib/server/deployment-target.mjs";
import { identifierIsRetired, retiredFingerprints } from "../src/lib/server/retired-targets.mjs";

const otherRef = "bbbbbbbbbbbbbbbbbbbb";
const productionRef = "aaaaaaaaaaaaaaaaaaaa";
const publishable = "sb_publishable_synthetic_key_only";
const api = "http://127.0.0.1:39821";
const local = {
  OLH_SUPABASE_URL: api,
  OLH_LOCAL_SUPABASE_URL: api,
  OLH_SUPABASE_PUBLISHABLE_KEY: publishable,
  OLH_AUTH_SITE_URL: "http://127.0.0.1:39823",
};
const v2 = {
  ...local,
  OLH_HEALTH_MODE: "v2",
  OLH_SLEEP_DB_URL: "postgresql://olw_manual_sleep_web:synthetic@127.0.0.1:39822/postgres",
  OLH_SLEEP_INTENT_KEY: "a".repeat(64),
};
const preview = { VERCEL_ENV: "preview", OLH_DEPLOYMENT_TIER: "preview" };
const production = {
  VERCEL_ENV: "production",
  OLH_DEPLOYMENT_TIER: "production",
  OLH_PRODUCTION_PROJECT_REF: productionRef,
  OLH_SUPABASE_URL: `https://${productionRef}.supabase.co`,
  OLH_SUPABASE_PUBLISHABLE_KEY: publishable,
  OLH_AUTH_SITE_URL: "https://health.example.invalid",
};
const jwt = role => [
  Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ role })).toString("base64url"),
  "synthetic",
].join(".");
const attachments = {
  ...local, OLH_ACCOUNT_MODE: "independent",
  OLH_ATTACHMENT_DB_URL: "postgresql://olh_stage30_web:synthetic@127.0.0.1:39822/postgres",
  OLH_ATTACHMENT_STORAGE_KEY: jwt("service_role"), OLH_ATTACHMENT_TICKET_KEY: "b".repeat(64),
};
const hosted = {
  ...production, VERCEL: "1", VERCEL_PROJECT_ID: "prj_synthetic", OLH_VERCEL_PROJECT_ID: "prj_synthetic",
  VERCEL_PROJECT_PRODUCTION_URL: "health.example.invalid", OLH_HOSTED_ENABLED: "1", OLH_ACCOUNT_MODE: "independent",
  OLH_ATTACHMENT_DB_URL: `postgresql://olh_stage30_web.${productionRef}:synthetic@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
  OLH_ATTACHMENT_DB_CA: rootCertificates[0], OLH_ATTACHMENT_STORAGE_KEY: "sb_secret_synthetic_key_only_0000",
  OLH_ATTACHMENT_TICKET_KEY: "c".repeat(64),
};

for (const [name, env] of [
  ["unconnected local build", {}],
  ["pinned local build", local],
  ["independent loopback accounts", { ...local, OLH_ACCOUNT_MODE: "independent" }],
  ["independent loopback attachment adapter", attachments],
  ["local compatibility anon JWT", { ...local, OLH_SUPABASE_PUBLISHABLE_KEY: jwt("anon") }],
  ["local V2 database role", v2],
  ["hosted preview without a backend", preview],
]) {
  test(name, () => assert.doesNotThrow(() => assertDeploymentTarget(env)));
}
for (const [name, env, error] of [
  ["local build against health production", { ...local, OLH_SUPABASE_URL: production.OLH_SUPABASE_URL }, /loopback/],
  ["local scope on Vercel", { ...local, VERCEL: "1" }, /hosting scope/],
  ["unmatched API pin", { ...local, OLH_LOCAL_SUPABASE_URL: "http://127.0.0.1:39824" }, /loopback/],
  ["independent accounts against legacy V2", { ...v2, OLH_ACCOUNT_MODE: "independent" }, /cannot be combined/],
  ["independent accounts without an Auth origin", { ...local, OLH_ACCOUNT_MODE: "independent", OLH_AUTH_SITE_URL: "" }, /cannot be combined/],
  ["unknown account mode", { ...local, OLH_ACCOUNT_MODE: "shared" }, /account mode/],
  ["attachment credential absent", { ...attachments, OLH_ATTACHMENT_TICKET_KEY: "" }, /scoped SQL role/],
  ["attachment adapter using the legacy SQL role", { ...attachments, OLH_ATTACHMENT_DB_URL: v2.OLH_SLEEP_DB_URL }, /scoped SQL role/],
  ["attachment adapter using a cloud DB", { ...attachments, OLH_ATTACHMENT_DB_URL: attachments.OLH_ATTACHMENT_DB_URL.replace("127.0.0.1", "database.example.invalid") }, /scoped SQL role/],
  ["attachment adapter using a publishable Storage key", { ...attachments, OLH_ATTACHMENT_STORAGE_KEY: publishable }, /scoped SQL role/],
  ["remote private attachment key found in a public environment slot", { ...attachments, NEXT_PUBLIC_FIXTURE_KEY: jwt("service_role") }, /browser credentials/],
  ["absent API pin", { ...local, OLH_LOCAL_SUPABASE_URL: "" }, /loopback/],
  ["ambiguous local URL", { ...local, OLH_SUPABASE_URL: api + "/other" }, /loopback/],
  ["local origin without a key", { ...local, OLH_SUPABASE_PUBLISHABLE_KEY: "" }, /publishable/],
  ["preview with cloud database", { ...preview, ...local, OLH_SUPABASE_URL: production.OLH_SUPABASE_URL }, /preview/],
  ["preview with local database", { ...preview, ...local }, /preview/],
  ["preview with a database credential only", { ...preview, OLH_SLEEP_DB_URL: v2.OLH_SLEEP_DB_URL }, /preview/],
  ["production URL does not match the configured project ref", { ...production, OLH_SUPABASE_URL: `https://${otherRef}.supabase.co` }, /configured production project/],
  ["production with no ref pin", { ...production, OLH_PRODUCTION_PROJECT_REF: "" }, /configured production project/],
  ["production with a malformed project ref", { ...production, OLH_PRODUCTION_PROJECT_REF: "not-a-project-ref", OLH_SUPABASE_URL: "https://not-a-project-ref.supabase.co" }, /configured production project/],
  ["production with localhost Auth site", { ...production, OLH_AUTH_SITE_URL: "http://localhost:3000" }, /HTTPS site origin/],
  ["production with HTTPS loopback", { ...production, OLH_AUTH_SITE_URL: "https://127.0.0.1" }, /HTTPS site origin/],
  ["production with API origin for Auth", { ...production, OLH_AUTH_SITE_URL: production.OLH_SUPABASE_URL }, /HTTPS site origin/],
  ["production with the right project before schema approval", production, /independent schema/],
  ["legacy public Supabase configuration", { ...local, NEXT_PUBLIC_SUPABASE_URL: api }, /legacy site settings/],
  ["legacy runtime tier copied into the app", { ...local, OLW_DEPLOYMENT_TIER: "development" }, /legacy site settings/],
  ["public health application key", { ...local, NEXT_PUBLIC_OLH_SUPABASE_PUBLISHABLE_KEY: publishable }, /browser credentials/],
  ["public service role JWT", { ...local, NEXT_PUBLIC_FIXTURE: jwt("service_role") }, /browser credentials/],
  ["private key in the publishable slot", { ...local, OLH_SUPABASE_PUBLISHABLE_KEY: "sb_secret_synthetic_test_only" }, /publishable/],
  ["V2 using postgres superuser", { ...v2, OLH_SLEEP_DB_URL: v2.OLH_SLEEP_DB_URL.replace("olw_manual_sleep_web", "postgres") }, /dedicated database role/],
  ["V2 targeting a different DB port", { ...v2, OLH_SLEEP_DB_URL: v2.OLH_SLEEP_DB_URL.replace("39822", "39825") }, /dedicated database role/],
]) {
  test(`rejects ${name}`, () => assert.throws(() => assertDeploymentTarget(env), error));
}

test("the local identity helper does not create a client for any cloud ref", () => {
  assert.equal(localSupabaseOrigin(local), api);
  assert.equal(localSupabaseOrigin(production), null);
  assert.equal(authSiteOrigin(local), local.OLH_AUTH_SITE_URL);
  const old = `https://${otherRef}.supabase.co`;
  assert.throws(() => assertDeploymentTarget({ ...production, OLH_SUPABASE_URL: old }), /configured production project/);
  assert.equal(localSupabaseOrigin({ ...local, OLH_SUPABASE_URL: old, OLH_LOCAL_SUPABASE_URL: old }), null);
});

test("runtime URL and key must equal the build, including blank offline values", () => {
  const built = { url: api, key: publishable };
  assert.doesNotThrow(() => assertDeploymentTarget(local, built));
  assert.throws(() => assertDeploymentTarget({ ...local, OLH_SUPABASE_URL: api + "1" }, built), /differs from the build/);
  assert.throws(() => assertDeploymentTarget({ ...local, OLH_SUPABASE_PUBLISHABLE_KEY: publishable + "_other" }, built), /differs from the build/);
  assert.throws(() => assertDeploymentTarget(local, { url: "", key: "" }), /differs from the build/);
});

test("approved hosted wiring pins the build, the Auth origin and the TLS session pooler", () => {
  const built = { url: hosted.OLH_SUPABASE_URL, key: publishable, site: hosted.OLH_AUTH_SITE_URL, projectId: hosted.VERCEL_PROJECT_ID };
  assert.doesNotThrow(() => assertDeploymentTarget(hosted, built));
  assert.equal(authSupabaseOrigin(hosted), hosted.OLH_SUPABASE_URL);
  assert.deepEqual(attachmentTarget(hosted)?.ssl, { ca: rootCertificates[0], rejectUnauthorized: true });
  assert.throws(() => assertDeploymentTarget(hosted, { ...built, projectId: "prj_previous" }), /differs from the build/);
  const changedSite = { ...hosted, OLH_AUTH_SITE_URL: "https://other.example.invalid", VERCEL_PROJECT_PRODUCTION_URL: "other.example.invalid" };
  assert.throws(() => assertDeploymentTarget(changedSite, built), /differs from the build/);
});

test("hosted opt-in rejects wrong project, legacy clients and unverified database connections", () => {
  for (const settings of [
    { VERCEL: "" }, { VERCEL_PROJECT_ID: "prj_couples" }, { VERCEL_PROJECT_PRODUCTION_URL: "couples.example.invalid" },
    { OLH_LOCAL_SUPABASE_URL: api }, { OLH_ACCOUNT_MODE: "" }, { OLH_SLEEP_INTENT_KEY: "legacy" },
  ]) {
    const env = { ...hosted, ...settings };
    assert.equal(authSupabaseOrigin(env), null);
    assert.throws(() => assertDeploymentTarget(env), /pinned independent Vercel project/);
  }
  for (const settings of [
    { OLH_ATTACHMENT_DB_URL: hosted.OLH_ATTACHMENT_DB_URL.replace(productionRef, otherRef) },
    { OLH_ATTACHMENT_DB_URL: hosted.OLH_ATTACHMENT_DB_URL.replace("olh_stage30_web", "postgres") },
    { OLH_ATTACHMENT_DB_URL: hosted.OLH_ATTACHMENT_DB_URL.replace(":5432/", ":6543/") },
    { OLH_ATTACHMENT_DB_URL: hosted.OLH_ATTACHMENT_DB_URL + "?sslmode=disable" },
    { OLH_ATTACHMENT_DB_URL: hosted.OLH_ATTACHMENT_DB_URL.replace("pooler.supabase.com", "pooler.example.invalid") },
    { OLH_ATTACHMENT_DB_CA: "" }, { OLH_ATTACHMENT_STORAGE_KEY: jwt("service_role") }, { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
  ]) {
    const env = { ...hosted, ...settings };
    assert.equal(attachmentTarget(env), null);
    assert.throws(() => assertDeploymentTarget(env), /verified TLS/);
  }
  assert.throws(() => assertDeploymentTarget({ ...preview, OLH_HOSTED_ENABLED: "1" }), /preview/);
});

test("hosted wiring rejects malformed certificate authorities before startup", () => {
  const fakePem = "-----BEGIN CERTIFICATE-----\ninvalid\n-----END CERTIFICATE-----";
  for (const ca of [fakePem, rootCertificates[0] + "\n" + fakePem, rootCertificates[0] + "\nextra"]) {
    assert.throws(() => assertDeploymentTarget({ ...hosted, OLH_ATTACHMENT_DB_CA: ca }), /verified TLS/);
  }
  assert.doesNotThrow(() => assertDeploymentTarget({ ...hosted, OLH_ATTACHMENT_DB_CA: rootCertificates.slice(0, 2).join("\n") }));
});

test("a new Supabase project starts when demo mode is off", () => {
  const ref = "cccccccccccccccccccc";
  const own = {
    OLH_DEPLOYMENT_TIER: "development",
    OLH_ACCOUNT_MODE: "independent",
    OLH_SUPABASE_URL: `https://${ref}.supabase.co`,
    OLH_SUPABASE_PUBLISHABLE_KEY: publishable,
    OLH_AUTH_SITE_URL: "http://127.0.0.1:39943",
  };
  assert.equal(identifierIsRetired(ref), false);
  assert.doesNotThrow(() => assertDeploymentTarget(own));
  assert.equal(authSupabaseOrigin(own), own.OLH_SUPABASE_URL);
  const site = "https://app.example.invalid";
  const netlify = {
    NETLIFY: "true", CONTEXT: "production", URL: site,
    OLH_DEPLOYMENT_TIER: "production", OLH_HOSTED_ENABLED: "1", OLH_ACCOUNT_MODE: "independent",
    OLH_PRODUCTION_PROJECT_REF: ref, OLH_SUPABASE_URL: `https://${ref}.supabase.co`,
    OLH_SUPABASE_PUBLISHABLE_KEY: publishable, OLH_AUTH_SITE_URL: site,
  };
  assert.doesNotThrow(() => assertDeploymentTarget(netlify));
  assert.equal(authSupabaseOrigin(netlify), netlify.OLH_SUPABASE_URL);
});

test("an original deployment identifier is refused", () => {
  const expected = [
    "10540b891a5a8f9aeef7eb23bcb73d0422e1f4f708a9f45304431aecd3f219c6",
    "265afc9471f195d5181712288eb626df4442fb5da01e350cdcf6961bc7713f9f",
    "3366c5faab2d13881828a4fc40fc3bea5d42c78380a8a5c1b2822affcb4b96a8",
    "001a46ee5ff288dd482afeb23bbf3c40a2ac749828340c0f9797f134972b4c41",
    "34295e30626dbbb51d107726495e02df9c04873b8cf03aba2089499554b5303f",
    "770e5c8e323cfb90bffbbb5b0c1833061cb6f11605ea62d3423899bfc52fb246",
    "5707c7bd5001c0ffeba1aeb5b76aef58a9b9a997f4f1a8f863edb100e7123f3f",
    "d112df579398b27f3d1e3f79be6ebe969150c8b1d7a85d30c4fb5ac44671b85a",
    "d0e835eab0ce1e2dbabad2826384ebbc245936416e83d6d694da35274ab32e40",
  ];
  assert.equal(retiredFingerprints.size, expected.length);
  assert.deepEqual([...retiredFingerprints].sort(), [...expected].sort());

  // Project refs are supplied at test time and are not stored in the repository.
  const declared = (process.env.OLH_RETIRED_PROJECT_REFS ?? "")
    .split(",")
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);
  if (!declared.length) return;
  const fingerprint = value => createHash("sha256").update(value).digest("hex");
  const seen = new Set();
  for (const ref of declared) {
    assert.match(ref, /^[a-z0-9]{20}$/);
    for (const value of [ref, `${ref}.supabase.co`, `https://${ref}.supabase.co`]) {
      const digest = fingerprint(value);
      seen.add(digest);
      assert.ok(retiredFingerprints.has(digest));
      assert.equal(identifierIsRetired(value), true);
    }
    assert.equal(identifierIsRetired(`  ${ref.toUpperCase()}  `), true);
    assert.equal(identifierIsRetired(`https://${ref.toUpperCase()}.supabase.co/`), true);
    assert.throws(() => assertDeploymentTarget({
      ...hosted,
      OLH_PRODUCTION_PROJECT_REF: ref,
      OLH_SUPABASE_URL: `https://${ref}.supabase.co`,
      OLH_ATTACHMENT_DB_URL: `postgresql://olh_stage30_web.${ref}:synthetic@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
    }), /original deployment/);
  }
  assert.equal(seen.size, retiredFingerprints.size);
  assert.deepEqual([...seen].sort(), [...expected].sort());
});

test("the real Next build rejects a mismatched project ref and localhost production Auth before bundling", () => {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:VERCEL|OLW_|OLH_|NEXT_PUBLIC_)/i.test(name)));
  for (const [settings, message] of [
    [{ ...production, OLH_SUPABASE_URL: `https://${otherRef}.supabase.co` }, /configured production project/],
    [{ ...production, OLH_AUTH_SITE_URL: "http://localhost:3000" }, /HTTPS site origin/],
  ]) {
    const result = spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "build", "--webpack"], {
      cwd: new URL("../", import.meta.url),
      env: { ...base, ...settings, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
      encoding: "utf8", timeout: 20_000,
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.ok(!result.stderr.includes(settings.OLH_SUPABASE_URL));
    assert.ok(!result.stderr.includes(publishable));
  }
});

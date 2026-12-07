import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const output = fileURLToPath(new URL("../.next/", import.meta.url));
const json = async file => JSON.parse(await readFile(join(output, file), "utf8"));
const manifest = await json("app-path-routes-manifest.json");
const routes = [...new Set(Object.values(manifest))].sort();
const allowed = [
  "/", "/_global-error", "/_not-found", "/api/health/profiles/[profileId]/manual-sleep", "/auth/confirm",
  "/api/health/attachments/[attachmentId]", "/api/health/attachments/[attachmentId]/access",
  "/api/health/attachments/[attachmentId]/content", "/api/health/attachments/reconcile",
  "/api/health/records/[recordId]/attachments",
  "/auth/recovery", "/auth/set-password", "/auth/signup", "/login", "/pairing", "/profile", "/records", "/robots.txt", "/sleep",
];
assert.deepEqual(routes, allowed.sort(), "the build must contain only the independent health routes");

const { redirects } = await json("routes-manifest.json");
for (const [source, destination] of [["/health", "/"], ["/health/settings", "/profile"]]) {
  assert.ok(redirects.some(route => route.source === source && route.destination === destination && route.statusCode === 307));
}
const actions = JSON.stringify(await json("server/server-reference-manifest.json"));
assert.doesNotMatch(actions, /features[\/](?:media|archive|albums|anniversaries|writing|music|adventures|memories|settings)[\/]/);

async function browserFiles(directory) {
  const files = await readdir(directory, { withFileTypes: true });
  const results = await Promise.all(files.map(file => {
    const path = join(directory, file.name);
    if (file.isDirectory()) return browserFiles(path);
    return file.name.endsWith(".js") ? [path] : [];
  }));
  return results.flat();
}
const assets = await browserFiles(join(output, "static"));
const forbidden = /sb_secret_[a-z0-9_-]{12,}|postgres(?:ql)?:\/\/[^\s'"]+|OLH_SLEEP_DB_URL|OLH_SLEEP_INTENT_KEY|OLH_BUILT_SUPABASE_PUBLISHABLE_KEY|OLH_ATTACHMENT_(?:DB_URL|DB_CA|STORAGE_KEY|TICKET_KEY)|\/api\/(?:media|exports)/i;
assert.ok(assets.length > 0);
const privateValues = ["OLH_ATTACHMENT_DB_URL", "OLH_ATTACHMENT_DB_CA", "OLH_ATTACHMENT_STORAGE_KEY", "OLH_ATTACHMENT_TICKET_KEY", "OLH_SLEEP_IMPORT_DSN"]
  .map(key => process.env[key]).filter(Boolean);
for (const path of assets) {
  const browserCode = await readFile(path, "utf8");
  assert.ok(!forbidden.test(browserCode), "a browser asset contains a legacy, demo or server-only reference");
  assert.ok(!privateValues.some(value => browserCode.includes(value)), "a browser asset contains a server credential");
}
console.log(JSON.stringify({ routes, compatibility_redirects: 2, browser_assets: assets.length, prohibited_matches: 0, status: "PASS" }, null, 2));

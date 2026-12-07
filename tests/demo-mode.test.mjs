import assert from "node:assert/strict";
import test from "node:test";
import { assertDemoIsolation, demoMode } from "../src/lib/server/demo-mode.mjs";
import { demoClient, demoUser } from "../src/features/demo/memory.mjs";

test("demo mode stays off unless it is explicitly isolated", () => {
  assert.equal(demoMode({}), false);
  assert.equal(demoMode({ OLH_DEMO: "1" }), true);
  assert.equal(demoMode({ OLH_DEMO: "1", OLH_SUPABASE_URL: "https://example.supabase.co" }), false);
  assert.throws(() => assertDemoIsolation({ OLH_DEMO: "1", OLH_SUPABASE_URL: "http://127.0.0.1:39941" }), /refuses every database/);
  assert.throws(() => assertDemoIsolation({ OLH_DEMO: "1", VERCEL_ENV: "production" }), /hosted platform/);
  assert.doesNotThrow(() => assertDemoIsolation({ OLH_DEMO: "1" }));
  assert.doesNotThrow(() => assertDemoIsolation({ OLH_SUPABASE_URL: "https://example.supabase.co" }));
});

test("demo records are fictional and stay in memory", async () => {
  const client = demoClient();
  const profile = await client.from("profiles").select("display_name").eq("user_id", demoUser.id).maybeSingle();
  const records = await client.from("health_records").select("*").order("recorded_on", { ascending: false }).limit(100);
  const shared = await client.from("record_share_grants").select("record_id").is("revoked_at", null);
  const attachments = await client.from("health_attachments").select("id", { count: "exact", head: true }).eq("status", "ready");
  assert.equal(profile.data.display_name, "示例甲");
  assert.equal(demoUser.email, "demo-a@example.com");
  assert.ok(records.data.every(row => row.title.startsWith("示例")));
  assert.equal(records.data.length, 12);
  assert.equal(shared.data.length, 2);
  assert.equal(attachments.count, 1);
  const refused = await client.rpc("olh_save_record", {}).abortSignal(AbortSignal.timeout(10));
  assert.equal(refused.error.code, "DEMO");
});

import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const origin = "https://healthy.fixture.invalid";
const recoveryReply = "如果此邮箱可以重设密码，你会收到一封邮件。";
const state = { status: "idle", message: "" };
const form = (fields) => {
  const output = new FormData();
  for (const [key, value] of Object.entries(fields)) output.set(key, value);
  return output;
};

function fixture() {
  const proof = new Map([
    ["a".repeat(64), { type: "invite", id: "A" }],
    ["b".repeat(64), { type: "recovery", id: "B" }],
    ["c".repeat(64), { type: "invite", id: "C" }],
    ["d".repeat(64), { type: "recovery", id: "B", expired: true }],
  ]);
  const calls = { otp: 0, updates: [], signouts: [], recovery: [] };
  const background = [];
  let localCookie = "";
  let sessionId = null;
  let revokeFails = false;
  const helpers = loadTs("src/features/auth/password-flow.ts", {
    "server-only": {}, "@supabase/supabase-js": {}, "@/lib/server/auth-session": {},
  });
  const { requestPasswordRecovery, finishPasswordFlow } = loadTs("src/features/auth/password-actions.ts", {
    "next/server": { after: (callback) => { background.push(callback); } },
    "next/headers": { cookies: async () => ({
      get: () => ({ value: localCookie }), set: (_, value, options) => {
        assert.equal(options.path, "/auth/set-password");
        assert.equal(options.maxAge, 0);
        localCookie = value;
      },
    }) },
    "@/lib/server/auth-session": { accountAccess: async (_, id) => id === "C" ? "denied" : "allowed" },
    "./password-flow": { ...helpers, authSiteOrigin: () => origin, temporaryAuthClient: () => ({ auth: {
      resetPasswordForEmail(email, options) { calls.recovery.push(options.redirectTo); if (email.startsWith("unknown")) throw new Error("unknown"); },
      verifyOtp({ type, token_hash }) {
        calls.otp++;
        const item = proof.get(token_hash);
        if (!item || item.expired || item.type !== type) return { error: "invalid", data: {} };
        proof.delete(token_hash);
        sessionId = item.id;
        return { data: { session: {}, user: { id: item.id } } };
      },
      getUser: () => ({ data: { user: { id: sessionId } } }),
      updateUser: () => { calls.updates.push(sessionId); return { error: null }; },
      signOut({ scope }) { calls.signouts.push(scope); sessionId = null; return { error: revokeFails }; },
    } }) },
  });
  const good = () => form({ password: "synthetic long password", confirmation: "synthetic long password" });
  return { calls, background, requestPasswordRecovery, finishPasswordFlow, good,
    handoff: (value) => { localCookie = value; }, failRevoke: () => { revokeFails = true; } };
}

test("invited A and recovering B get separate one-use flows and revoke old sessions", async () => {
  const f = fixture();
  for (const [type, token] of [["invite", "a"], ["recovery", "b"]]) {
    for (const expected of ["done", "error"]) {
      f.handoff(`${type}:${token.repeat(64)}`);
      assert.equal((await f.finishPasswordFlow(state, f.good())).status, expected);
    }
  }
  assert.deepEqual(f.calls.updates, ["A", "B"]);
  assert.deepEqual(f.calls.signouts, ["global", "global"]);
});

test("expired links and uninvited users cannot set a password", async () => {
  const f = fixture();
  f.handoff(`recovery:${"d".repeat(64)}`);
  const expired = await f.finishPasswordFlow(state, f.good());
  f.handoff(`invite:${"c".repeat(64)}`);
  const uninvited = await f.finishPasswordFlow(state, f.good());
  assert.equal(expired.message, uninvited.message);
  assert.deepEqual(f.calls.updates, []);
  assert.deepEqual(f.calls.signouts, ["local"]);
});

test("invalid password input leaves the handoff available and revocation failure is visible", async () => {
  const f = fixture();
  f.handoff(`invite:${"a".repeat(64)}`);
  assert.equal((await f.finishPasswordFlow(state, form({ password: "short" }))).status, "error");
  assert.equal(f.calls.otp, 0);
  f.failRevoke();
  const saved = await f.finishPasswordFlow(state, f.good());
  assert.equal(saved.status, "error");
  assert.match(saved.message, /撤销尚未确认/);
  assert.deepEqual(f.calls.updates, ["A"]);
});

test("recovery exposes the same reply and fixed redirect for known and unknown emails", async () => {
  const f = fixture();
  for (const email of ["a@fixture.invalid", "unknown@fixture.invalid", "bad-input"]) {
    const response = await f.requestPasswordRecovery(state, form({ email, redirectTo: "https://wrong.invalid" }));
    assert.equal(response.status, "done");
    assert.equal(response.message, recoveryReply);
  }
  assert.deepEqual(f.calls.recovery, [], "The reply must not wait for the provider");
  await Promise.all(f.background.map(callback => callback()));
  assert.deepEqual(f.calls.recovery, [origin + "/auth/confirm", origin + "/auth/confirm"]);
});

test("Auth callback accepts an exact origin and only its own landing path", () => {
  const helpers = loadTs("src/features/auth/password-flow.ts", {
    "server-only": {}, "@supabase/supabase-js": {}, "@/lib/server/auth-session": {},
  });
  let independent = false;
  const { GET } = loadTs("src/app/(public)/auth/confirm/route.ts", {
    "next/server": { NextResponse: { redirect: (url) => ({
      url: url.href, headers: new Headers(), cookies: { set(name, value, options) { this.entry = { name, value, options }; } },
    }) } },
    "@/features/auth/password-flow": { ...helpers, authSiteOrigin: () => origin },
    "@/lib/server/auth-session": { independentAccounts: () => independent },
  });
  const headers = new Headers({ host: new URL(origin).host });
  const fixed = GET({ headers, nextUrl: new URL(`/auth/confirm?type=invite&token_hash=${"a".repeat(64)}`, origin) });
  assert.equal(fixed.url, origin + "/auth/set-password");
  assert.equal(fixed.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(fixed.cookies.entry.options.httpOnly, true);
  assert.equal(fixed.cookies.entry.options.secure, true);
  const foreign = GET({ headers: new Headers({ host: "foreign.fixture.invalid" }), nextUrl: new URL(origin + "/auth/confirm") });
  assert.equal(foreign.status, 404);
  const wrongScheme = GET({ headers, nextUrl: new URL(origin.replace("https:", "http:") + "/auth/confirm") });
  assert.equal(wrongScheme.status, 404);
  const redirectParam = GET({ headers, nextUrl: new URL(`/auth/confirm?type=invite&token_hash=${"a".repeat(64)}&redirect_to=https://wrong.invalid`, origin) });
  assert.equal(redirectParam.url, origin + "/auth/set-password?invalid=1");
  assert.equal(redirectParam.cookies.entry.options.maxAge, 0);
  const signupUrl = new URL(`/auth/confirm?type=signup&token_hash=${"b".repeat(64)}`, origin);
  assert.equal(GET({ headers, nextUrl: signupUrl }).url, origin + "/auth/set-password?invalid=1");
  independent = true;
  const signup = GET({ headers, nextUrl: signupUrl });
  assert.equal(signup.url, origin + "/auth/signup");
  assert.equal(signup.cookies.entry.name, helpers.SIGNUP_PROOF_COOKIE);
  assert.equal(signup.cookies.entry.options.path, "/auth/signup");
  assert.equal(signup.cookies.entry.options.httpOnly, true);
  assert.equal(signup.headers.get("Referrer-Policy"), "no-referrer");
  signupUrl.searchParams.set("next", "/pairing");
  assert.equal(GET({ headers, nextUrl: signupUrl }).url, origin + "/auth/signup?invalid=1");
});

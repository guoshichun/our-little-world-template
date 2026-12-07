import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './helpers/load-ts.mjs';

const cookies = ['olh-auth-token', 'olh-auth-token.0', 'olh-auth-token-code-verifier', 'other-cookie'];
function harness(signOut, missingConfig = false, sessionCookies = cookies) {
  const deleted = [];
  const redirects = [];
  const scopes = [];
  const nextNavigation = { redirect: (path) => { redirects.push(path); throw new Error('fixture redirect'); } };
  const getAuthConfig = () => missingConfig ? null : { url:'https://local.example.invalid' };
  const auth = loadTs('src/lib/server/auth.ts', {
    'server-only': {},
    'next/headers': { cookies: async () => ({ getAll: () => sessionCookies.map(name => ({name})), set: (name, value, options) => {
      assert.equal(value, ''); assert.equal(options.maxAge, 0); deleted.push(name);
    } }) },
    'next/navigation': nextNavigation,
    '@supabase/ssr': { createServerClient: () => ({ auth: { signOut: ({scope}) => { scopes.push(scope); return signOut(); } } }) },
    './auth-session': {
      ...loadTs('src/lib/server/auth-session.ts', { 'server-only': {} }),
      getAuthConfig: () => missingConfig ? null : { ...getAuthConfig(), publishableKey:'fixture-only' },
    },
  });
  const { logout } = loadTs('src/features/auth/actions.ts', {
    'server-only': {},
    'next/navigation': nextNavigation,
    '@supabase/supabase-js': { isAuthError: () => false },
    '@/lib/server/auth': auth,
  });
  return { logout, deleted, redirects, scopes };
}

test('repeated logout with no session skips the Auth request and clears leftover verifier state', async () => {
  const h = harness(async () => { throw new Error('unexpected logout request'); }, false, [cookies[2], cookies[3]]);
  await assert.rejects(h.logout(), /fixture redirect/);
  assert.deepEqual(h.scopes, []);
  assert.deepEqual(h.deleted, [cookies[2]]);
  assert.deepEqual(h.redirects, ['/login']);
});

test('confirmed local Auth logout removes only this project cookies', async () => {
  const h = harness(async () => ({error:null}));
  await assert.rejects(h.logout(), /fixture redirect/);
  assert.deepEqual(h.scopes, ['local']);
  assert.deepEqual(h.deleted, cookies.slice(0, 3));
  assert.deepEqual(h.redirects, ['/login']);
});

for (const [label, signOut, missing] of [
  ['returned Auth error', async () => ({error:new Error('fixture')}), false],
  ['Auth transport failure', async () => { throw new Error('fixture'); }, false],
  ['absent environment configuration', async () => ({error:null}), true],
]) {
  test(label + ' reports unconfirmed server revocation and keeps the existing local cleanup', async () => {
    const h = harness(signOut, missing);
    await assert.rejects(h.logout(), /fixture redirect/);
    assert.deepEqual(h.deleted, missing ? [] : cookies.slice(0, 3));
    assert.deepEqual(h.redirects, ['/login?logout=unconfirmed']);
    assert.deepEqual(h.scopes, missing ? [] : ['local']);
  });
}

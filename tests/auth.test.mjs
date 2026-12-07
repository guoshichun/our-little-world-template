import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { NextRequest, NextResponse } = require('next/server');
const accountA = '11111111-1111-4111-8111-111111111111';
const accountB = '22222222-2222-4222-8222-222222222222';
const fixtureEnv = {
  OLH_SUPABASE_URL: 'https://fixture.supabase.co',
  OLH_SUPABASE_PUBLISHABLE_KEY: 'fixture-only-not-a-key',
};

// Execute the real TS modules with fake SDK responses; never load .env or use network.
function load(relativePath, mocks, env = fixtureEnv) {
  const source = readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports, URL, FormData, AbortSignal, process: { env },
    require(name) {
      assert.ok(Object.hasOwn(mocks, name), `Unexpected import: ${name}`);
      return mocks[name];
    },
  });
  return exports;
}

function authSession(env = fixtureEnv) {
  return load('src/lib/server/auth-session.ts', {
    'server-only': {},
    './deployment-target.mjs': { authSupabaseOrigin: input => input.OLH_SUPABASE_URL },
    './demo-mode.mjs': { demoMode: () => false },
  }, env);
}

function membership(table, failure = false) {
  assert.equal(table, 'authorized_users');
  let identity;
  return {
    select(column) { assert.equal(column, 'user_id'); return this; },
    eq(column, id) { assert.equal(column, 'user_id'); identity = id; return this; },
    abortSignal() { return this; },
    retry() { return this; },
    async maybeSingle() {
      return { data: [accountA, accountB].includes(identity) ? { user_id: identity } : null,
        error: failure ? new Error('fixture unavailable') : null };
    },
  };
}

function redirect(location) { throw new Error(`redirect:${location}`); }
function request(path = '/') { return new NextRequest(`http://localhost:3000${path}`); }
function proxyFor(getUser, env = fixtureEnv, signOut = async () => ({}), from = membership) {
  return load('src/proxy.ts', {
    'next/server': { NextRequest, NextResponse },
    '@/lib/server/auth-session': authSession(env),
    '@supabase/ssr': {
      createServerClient(_url, _key, options) {
        return { auth: { getUser: () => getUser(options), signOut }, from };
      },
    },
  }, env).proxy;
}

test('anonymous, expired, wrong user, service outage and missing configuration fail closed', async () => {
  const cases = [
    proxyFor(async () => ({ data: { user: null } })),
    proxyFor(async () => ({ data: { user: null }, error: { code: 'expired' } })),
    proxyFor(async () => ({ data: { user: { id: 'wrong-user' } } })),
    proxyFor(async () => ({ data: { user: { id: accountA } }, error: { code: 'expired' } }),
      fixtureEnv, undefined, () => assert.fail('Unverified identity must not query membership')),
    proxyFor(async () => ({ data: { user: { id: accountA } } }), fixtureEnv, undefined, table => membership(table, true)),
    proxyFor(async () => { throw new Error('offline'); }),
    proxyFor(async () => { assert.fail('SDK should not run'); }, {}),
  ];
  for (const proxy of cases) {
    const response = await proxy(request());
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('location'), 'http://localhost:3000/login');
    assert.match(response.headers.get('cache-control'), /private.*no-store/);
  }
});

test('SDK refresh updates downstream request and browser cookies and prevents caching', async () => {
  const incoming = request();
  const proxy = proxyFor(async ({ cookies }) => {
    cookies.setAll([{ name: 'olh-auth-token.0', value: 'fixture-refreshed', options: { path: '/', httpOnly: false } }], { 'Cache-Control': 'no-store' });
    assert.equal(cookies.getAll().find(c => c.name.endsWith('.0')).value, 'fixture-refreshed');
    return { data: { user: { id: accountA } } };
  });
  const response = await proxy(incoming);
  assert.equal(response.status, 200);
  assert.equal(incoming.cookies.get('olh-auth-token.0').value, 'fixture-refreshed');
  assert.equal(response.cookies.get('olh-auth-token.0').value, 'fixture-refreshed');
  const cookie = response.cookies.get('olh-auth-token.0');
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, 'lax');
  assert.equal(cookie.path, '/');
  assert.equal(cookie.maxAge, 604800);
  assert.match(response.headers.get('cache-control'), /private.*no-store/);
});

test('rejected user redirect retains cleared cookie and local-only sign-out', async () => {
  let options;
  const proxy = proxyFor(async value => {
    options = value;
    return { data: { user: { id: 'wrong-user' } } };
  }, fixtureEnv, async scope => {
    assert.equal(scope.scope, 'local');
    options.cookies.setAll([{ name: 'olh-auth-token', value: '', options: { path: '/', maxAge: 0 } }], {});
    return {};
  });
  const response = await proxy(request());
  assert.equal(response.status, 307);
  assert.equal(response.cookies.get('olh-auth-token').maxAge, 0);
});

test('both invited accounts can reach private pages with no-store', async () => {
  for (const id of [accountA, accountB]) {
    for (const path of ['/', '/login']) {
      const response = await proxyFor(async () => ({ data: { user: { id } } }))(request(path));
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control'), /private.*no-store/);
    }
  }
});

test('anonymous private API requests return 401 JSON instead of an HTML login redirect', async () => {
  const response = await proxyFor(async () => ({ data: { user: null } }))(request('/api/health/profiles/fixture/manual-sleep'));
  assert.equal(response.status,401);
  assert.equal(response.headers.get('location'),null);
  assert.match(response.headers.get('cache-control'),/private.*no-store/);
  assert.ok((await response.json()).message);
});

test('page-level authorization independently rejects missing, wrong, errored and offline sessions', async () => {
  for (const response of [
    { data: { user: null }, error: null },
    { data: { user: { id: 'wrong' } }, error: null },
    { data: { user: { id: accountA } }, error: { code: 'bad_jwt' } },
    new Error('offline'),
  ]) {
    const auth = load('src/lib/server/auth.ts', {
      'server-only': {},
      '@/features/demo/memory.mjs': { demoUser: { id: 'demo' } },
      './auth-session': authSession(),
      'next/headers': { cookies: async () => ({ getAll: () => [] }) },
      'next/navigation': { redirect },
      '@supabase/ssr': { createServerClient: () => ({ from: membership, auth: { getUser: async () => {
        if (response instanceof Error) throw response;
        return response;
      } } }) },
    });
    const layout = load('src/app/(private)/layout.tsx', {
      '@/lib/server/auth': auth,
    }).default;
    await assert.rejects(() => layout({ children: 'private' }), /redirect:\/login/);
  }
});

for (const mode of ['success', 'returned error', 'thrown error']) {
  test(`logout clears only this project's cookie chunks even with ${mode}`, async () => {
    const deleted = [];
    const names = ['olh-auth-token', 'olh-auth-token.0', 'olh-auth-token.1', 'olh-auth-token-code-verifier', 'sb-other-auth-token', 'theme'];
    const auth = load('src/lib/server/auth.ts', {
      'server-only': {},
      '@/features/demo/memory.mjs': { demoUser: { id: 'demo' } },
      './auth-session': authSession(),
      'next/navigation': { redirect },
      'next/headers': { cookies: async () => ({ getAll: () => names.map(name => ({ name })), set: (name, value, opts) => {
        assert.equal(value, ''); assert.equal(opts.maxAge, 0); assert.equal(opts.httpOnly, true);
        assert.equal(opts.secure, true); assert.equal(opts.path, '/'); deleted.push(name);
      } }) },
      '@supabase/ssr': { createServerClient: () => ({ auth: { signOut: async options => {
        assert.equal(options.scope, 'local');
        if (mode === 'thrown error') throw new Error('offline');
        return { error: mode === 'returned error' ? new Error('offline') : null };
      } } }) },
    });
    const actions = load('src/features/auth/actions.ts', {
      'next/navigation': { redirect },
      '@supabase/supabase-js': { isAuthError: () => false },
      '@/lib/server/auth': auth,
      '@/lib/server/auth-session': authSession(),
    });
    await assert.rejects(actions.logout, /redirect:\/login/);
    assert.deepEqual(deleted, names.slice(0, 4));
  });
}

test('login trusts verified Auth identity and cleans up an uninvited or unverifiable account', async () => {
  for (const [id, unavailable, mismatched] of [
    [accountA, false, false], [accountB, false, false], ['not-invited', false, false],
    [accountB, true, false], [accountB, false, true],
  ]) {
    let cleared = 0;
    let signedOut = 0;
    const client = {
      auth: {
        async signInWithPassword() { return { data: { user: { id: mismatched ? accountA : id } } }; },
        async getUser() { return { data: { user: { id } } }; },
        async signOut() { signedOut++; },
      },
      from: table => {
        assert.equal(mismatched, false, 'Inconsistent Auth identity must not query membership');
        return membership(table, unavailable);
      },
    };
    const actions = load('src/features/auth/actions.ts', {
      'next/navigation': { redirect },
      '@supabase/supabase-js': { isAuthError: () => false },
      '@/lib/server/auth': { getAuthConfig: authSession().getAuthConfig, createSupabaseServerClient: async () => client,
        async clearAuthCookies() { cleared++; } },
      '@/lib/server/auth-session': authSession(),
    });
    const form = new FormData();
    form.set('email', 'fixture@example.invalid');
    form.set('password', 'fixture-only');
    form.set('user_id', accountA);
    if (id !== 'not-invited' && !unavailable && !mismatched) {
      await assert.rejects(actions.login({}, form), /redirect:\/$/);
      assert.equal(cleared, 0);
    } else {
      const response = await actions.login({}, form);
      assert.match(response.error, mismatched ? /会话未能保存/ : unavailable ? /暂时无法验证/ : /没有访问权限/);
      assert.equal(cleared, 1);
      assert.equal(signedOut, 1);
    }
  }
});

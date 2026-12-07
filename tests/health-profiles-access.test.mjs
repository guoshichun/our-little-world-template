import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './helpers/load-ts.mjs';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const unlisted = '33333333-3333-4333-8333-333333333333';
const profileA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const profileB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherProfile = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const requestId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

async function createHealthDatabase(t) {
  // Local in-memory PostgreSQL with synthetic Auth users and JWT claims.
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role authenticator nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  for (const file of [
    '20261118000000_authorized_users.sql',
    '20261118000100_health_profiles_foundation.sql',
    '20261119000100_health_profiles_read.sql',
    '20261119000200_health_sleep_read.sql',
  ]) await db.exec(readFileSync(new URL(`./fixtures/database/${file}`, import.meta.url), 'utf8'));

  await db.query('insert into auth.users (id) values ($1), ($2), ($3)', [owner, other, unlisted]);
  await db.query('insert into public.authorized_users (user_id) values ($1), ($2)', [owner, other]);
  await db.query(`
    insert into health_private.health_profiles (profile_id, account_user_id, slot, display_name, report_timezone)
    values ($1, $2, 'partner_b', null, 'UTC'), ($3, $2, 'partner_a', 'Fixture A', 'Asia/Shanghai')
  `, [profileB, owner, profileA]);

  async function identity(userId, role = 'authenticated') {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? '']);
    await db.exec(`set role ${role}`);
  }
  return { db, identity };
}

test('health profile RPC respects roles, membership, ownership, and active state', async t => {
  const { db, identity } = await createHealthDatabase(t);
  const getProfiles = () => db.query('select * from public.list_health_profiles()');

  await identity(null, 'anon');
  await assert.rejects(getProfiles(), { code: '42501' });
  await identity(owner, 'service_role');
  await assert.rejects(getProfiles(), { code: '42501' });
  for (const id of [null, unlisted]) {
    await identity(id);
    await assert.rejects(getProfiles(), { code: 'PT403' });
  }
  await identity(other);
  assert.deepEqual((await getProfiles()).rows, []);

  await db.exec('reset role');
  await db.query(`
    insert into health_private.health_profiles (profile_id, account_user_id, slot, report_timezone)
    values ($1, $2, 'partner_a', 'UTC')
  `, [otherProfile, other]);
  await identity(owner);
  assert.deepEqual((await getProfiles()).rows, [
    { profile_id: profileA, slot: 'partner_a', display_name: 'Fixture A', report_timezone: 'Asia/Shanghai' },
    { profile_id: profileB, slot: 'partner_b', display_name: null, report_timezone: 'UTC' },
  ]);
  await assert.rejects(db.query('delete from health_private.health_profiles where profile_id = $1', [profileA]), { code: '42501' });
  await identity(other);
  assert.deepEqual((await getProfiles()).rows.map(row => row.profile_id), [otherProfile]);

  await db.exec('reset role');
  await db.query('select health_private.begin_profile_delete($1, $2, 0, $3)', [owner, profileA, requestId]);
  await identity(owner);
  assert.deepEqual((await getProfiles()).rows.map(row => row.profile_id), [profileB]);

  await db.exec('reset role');
  await db.query('delete from public.authorized_users where user_id = $1', [owner]);
  await identity(owner);
  await assert.rejects(getProfiles(), { code: 'PT403' });
});

test('sleep RPC requires an active owned profile and reads only current scoped records', async t => {
  const { db, identity } = await createHealthDatabase(t);
  const start = '1795010400000000001';
  const end = '1795039200000000002';
  const totals = {
    asleep: '25200000000000', core: '18000000000000', deep: '3600000000000', rem: '3600000000000',
    awake: null, unknown: null, conflict: null, unrecorded: null, inBed: null,
  };
  async function insertRecord({
    profile = profileA, account = owner, key, date = '2026-11-19', timezone = 'Asia/Shanghai',
    current = true, version = 'fixture-v1',
  }) {
    const { rows: [{ id }] } = await db.query(`
      insert into health_private.sleep_records (
        account_user_id, profile_id, record_key, start_ns, end_ns, wake_date, report_timezone,
        model_version, input_epoch, totals_ns, rem_status, is_current, computed_at
      ) values ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,'complete',$10,now()) returning id
    `, [account, profile, key, start, end, date, timezone, version, JSON.stringify(totals), current]);
    return id;
  }
  const getSleep = async id => (await db.query(
    'select public.list_health_sleep_records($1) as records', [id],
  )).rows[0].records;

  await identity(null, 'anon');
  await assert.rejects(getSleep(profileA), { code: '42501' });
  await identity(owner, 'service_role');
  await assert.rejects(getSleep(profileA), { code: '42501' });
  for (const id of [null, unlisted, other]) {
    await identity(id);
    await assert.rejects(getSleep(profileA), { code: 'PT403' });
  }
  await identity(owner);
  assert.deepEqual(await getSleep(profileA), []);
  assert.deepEqual(await getSleep(profileB), []);
  await assert.rejects(getSleep(null), { code: 'PT403' });
  await assert.rejects(getSleep(otherProfile), { code: 'PT403' });
  await assert.rejects(getSleep('invalid-uuid'), { code: '22P02' });

  await db.exec('reset role');
  await db.query(`
    insert into health_private.health_profiles (profile_id, account_user_id, slot, report_timezone)
    values ($1, $2, 'partner_a', 'UTC')
  `, [otherProfile, other]);
  const aOlder = await insertRecord({ key: 'older', date: '2026-11-18' });
  const aLatest = await insertRecord({ key: 'shared-key' });
  const bLatest = await insertRecord({ key: 'shared-key', profile: profileB, timezone: 'UTC' });
  const cLatest = await insertRecord({ key: 'shared-key', profile: otherProfile, account: other, timezone: 'UTC' });
  await insertRecord({ key: 'other-timezone', timezone: 'UTC' });
  await insertRecord({ key: 'unpublished', current: false });

  await identity(owner);
  const a = await getSleep(profileA);
  assert.deepEqual(a.map(row => row.id), [aLatest, aOlder]);
  assert.deepEqual(a[0], {
    id: aLatest, profile_id: profileA, wake_date: '2026-11-19', report_timezone: 'Asia/Shanghai',
    start_ns: start, end_ns: end, asleep_ns: totals.asleep, rem_ns: totals.rem, rem_status: 'complete',
  });
  assert.deepEqual((await getSleep(profileB)).map(row => row.id), [bLatest]);
  assert.deepEqual(await getSleep(profileA), a);
  await assert.rejects(getSleep(otherProfile), { code: 'PT403' });
  await assert.rejects(db.query('update health_private.sleep_records set is_current = false'), { code: '42501' });
  await identity(other);
  assert.deepEqual((await getSleep(otherProfile)).map(row => row.id), [cLatest]);

  await db.exec('reset role');
  await insertRecord({ key: 'shared-key', version: 'fixture-v2' });
  await identity(owner);
  await assert.rejects(getSleep(profileA), { code: 'PT409' });
  assert.deepEqual((await getSleep(profileB)).map(row => row.id), [bLatest]);

  await db.exec('reset role');
  await db.query('update health_private.health_profiles set data_epoch = 1 where profile_id = $1', [profileA]);
  await identity(owner);
  assert.deepEqual(await getSleep(profileA), []);
  await db.exec('reset role');
  await db.query('select health_private.begin_profile_delete($1, $2, 1, $3)', [owner, profileA, requestId]);
  await identity(owner);
  await assert.rejects(getSleep(profileA), { code: 'PT403' });
  assert.deepEqual((await getSleep(profileB)).map(row => row.id), [bLatest]);
  await db.exec('reset role');
  await db.query('select health_private.finish_profile_delete($1, $2, 2, $3)', [owner, profileA, requestId]);
  await identity(owner);
  await assert.rejects(getSleep(profileA), { code: 'PT403' });
  await db.exec('reset role');
  await db.query('delete from public.authorized_users where user_id = $1', [owner]);
  await identity(owner);
  await assert.rejects(getSleep(profileB), { code: 'PT403' });
});

test('two authorized accounts create and read manual sleep through the real database draft and cannot cross scopes', async t => {
  const { db, identity } = await createHealthDatabase(t);
  await db.query(`insert into health_private.health_profiles (profile_id, account_user_id, slot, report_timezone)
    values ($1, $2, 'partner_a', 'UTC')`, [otherProfile, other]);
  await db.exec(readFileSync(new URL('./fixtures/database/20261120000100_health_manual_sleep_entries.sql', import.meta.url), 'utf8'));

  async function withinScope(account, profile, sql, params) {
    return db.transaction(async tx => {
      await tx.exec('set local role health_manual_sleep_api');
      await tx.query("select set_config('health.manual_sleep_account_id', $1, true), set_config('health.manual_sleep_profile_id', $2, true)", [account, profile]);
      return tx.query(sql, params);
    });
  }
  const readSql = 'select * from health_private.get_manual_sleep_entry($1::uuid, $2::uuid)';
  const writeSql = `select * from health_private.mutate_manual_sleep_entry(
    $1::uuid, $2::uuid, now(), $3::text, $4::uuid, $5::integer,
    1795010400000000000, 1795039200000000000, 25200000000000, null, null, null)`;
  const create = async (account, profile) => (await withinScope(account, profile, writeSql,
    [profile, randomUUID(), 'create', null, null])).rows[0];
  const a = await create(owner, profileA);
  const b = await create(other, otherProfile);
  assert.equal(a.entry_revision, 1);
  assert.equal(b.entry_revision, 1);
  assert.notEqual(a.entry_id, b.entry_id);

  for (const [account, profile, own, foreignProfile, foreign] of [
    [owner, profileA, a, otherProfile, b],
    [other, otherProfile, b, profileA, a],
  ]) {
    const ownRead = await withinScope(account, profile, readSql, [profile, own.entry_id]);
    assert.equal(ownRead.rows[0]?.id, own.entry_id);
    assert.equal(ownRead.rows[0]?.profile_id, profile);
    await assert.rejects(withinScope(account, foreignProfile, readSql, [foreignProfile, foreign.entry_id]), { code: 'PT403' });
    assert.deepEqual((await withinScope(account, profile, readSql, [profile, foreign.entry_id])).rows, []);
    await assert.rejects(withinScope(account, foreignProfile, writeSql,
      [foreignProfile, randomUUID(), 'edit', foreign.entry_id, 1]), { code: 'PT403' });
    await assert.rejects(withinScope(account, profile, writeSql,
      [profile, randomUUID(), 'edit', foreign.entry_id, 1]), { code: 'PT404' });
  }
  await assert.rejects(withinScope(unlisted, profileA, readSql, [profileA, a.entry_id]), { code: 'PT403' });
  for (const [userId, role] of [[null, 'anon'], [unlisted, 'authenticated']]) {
    await identity(userId, role);
    await assert.rejects(db.query(readSql, [profileA, a.entry_id]), { code: '42501' });
    await assert.rejects(db.query(writeSql, [profileA, randomUUID(), 'edit', a.entry_id, 1]), { code: '42501' });
  }
  assert.deepEqual((await db.query('select user_id from public.authorized_users')).rows, []);
  await assert.rejects(db.query('insert into public.authorized_users (user_id) values ($1)', [unlisted]), { code: '42501' });
  await db.exec('reset role');
  assert.equal((await withinScope(owner, profileA, readSql, [profileA, a.entry_id])).rows[0].revision, 1);
  assert.equal((await withinScope(other, otherProfile, readSql, [otherProfile, b.entry_id])).rows[0].revision, 1);
});

const testUrl = 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co';
const localApi = 'http://127.0.0.1:39821';
const rows = [
  { profile_id: profileA, slot: 'partner_a', display_name: '测试档案甲', report_timezone: 'Asia/Shanghai' },
  { profile_id: profileB, slot: 'partner_b', display_name: '测试档案乙', report_timezone: 'UTC' },
];

function mockService({
  url = localApi, user = owner, authError = null, membership = { data: { user_id: owner }, error: null },
  response = { data: rows, error: null },
  sleepResponse = () => ({ data: [], error: null }),
} = {}) {
  const calls = [];
  const { healthMode } = loadTs('src/features/health/health-mode.ts', { 'server-only': {} });
  const service = loadTs('src/features/health/profile-service.ts', {
    'server-only': {},
    './health-mode': { healthMode: env => healthMode({ NODE_ENV: 'development', ...env }) },
    '@supabase/supabase-js': { isAuthRetryableFetchError: e => e.retryable === true },
    '@/lib/server/auth': {
      getAuthConfig: () => ({ url }),
      createSupabaseServerClient: async () => {
        calls.push('client');
        return {
          auth: { async getUser() { calls.push('getUser'); return { data: { user: user ? { id: user } : null }, error: authError }; } },
          from(table) {
            calls.push(table);
            return {
              select(column) { calls.push(column); return this; },
              eq(key, value) { calls.push([key, value]); return this; },
              abortSignal() { return this; },
              retry() { return this; },
              async maybeSingle() { return membership; },
            };
          },
          rpc(name, args) {
            calls.push(args ? [name, args.p_profile_id] : name);
            return {
              abortSignal() { return this; },
              async retry() { return name === 'list_health_profiles' ? response : sleepResponse(args.p_profile_id); },
            };
          },
        };
      },
    },
  }, { env: { OLH_LOCAL_SUPABASE_URL: localApi } });
  return { ...service, calls };
}

test('health data access is confined to the pinned loopback project', async () => {
  const service = mockService({ url: 'https://other-project.supabase.co' });
  assert.equal(service.isHealthProfilesEnabled({ NODE_ENV: 'production', OLH_SUPABASE_URL: testUrl }), false);
  assert.equal(service.isHealthProfilesEnabled({ NODE_ENV: 'development', OLH_SUPABASE_URL: testUrl + '.example/' }), false);
  assert.equal(service.isHealthProfilesEnabled({ NODE_ENV: 'development', OLH_SUPABASE_URL: testUrl + '/' }), false);
  assert.equal(service.isHealthProfilesEnabled({ NODE_ENV: 'development', OLH_SUPABASE_URL: localApi + '/', OLH_LOCAL_SUPABASE_URL: localApi }), true);
  assert.equal((await service.loadHealthProfiles()).status, 'unavailable');
  assert.deepEqual(service.calls, []);
});

test('local health reads require a development-only opt-in for the exact loopback API', async () => {
  const service = mockService();
  const localUrl = 'http://127.0.0.1:38621';
  const development = { NODE_ENV: 'development', OLH_SUPABASE_URL: localUrl };
  const local = { ...development, OLH_LOCAL_SUPABASE_URL: localUrl };
  assert.equal(service.isHealthProfilesEnabled(development), false);
  assert.equal(service.isHealthProfilesEnabled(local), true);
  assert.equal(service.isHealthProfilesEnabled({ ...local, OLH_SUPABASE_URL: localUrl + '/' }), true);
  assert.equal(service.isHealthProfilesEnabled({ ...local, NODE_ENV: 'production' }), false);
  assert.equal(service.isHealthProfilesEnabled({ ...local, OLH_SUPABASE_URL: 'http://127.0.0.1:38521' }), false);
  for (const url of ['http://192.168.0.101:38621', 'http://localhost:38621', 'http://127.0.0.1:70000',
    'http://127.0.0.1:38621/proxy', 'http://127.0.0.1:38621@external.invalid']) {
    assert.equal(service.isHealthProfilesEnabled({ ...development, OLH_SUPABASE_URL: url, OLH_LOCAL_SUPABASE_URL: url }), false);
  }
});

test('every profile request verifies Auth, then the allowlist, then the scoped RPC', async () => {
  const service = mockService({ response: { data: rows.map(row => ({ ...row, internal: 'discarded' })), error: null } });
  for (let i = 0; i < 3; i++) {
    const result = await service.loadHealthProfiles();
    assert.equal(result.status, 'ready');
    assert.equal(JSON.stringify(result.profiles), JSON.stringify(rows));
  }
  const order = ['client', 'getUser', 'authorized_users', 'user_id', ['user_id', owner], 'list_health_profiles'];
  assert.equal(JSON.stringify(service.calls), JSON.stringify([...order, ...order, ...order]));
});

test('unverified or unlisted sessions fail closed before the RPC', async () => {
  for (const inputs of [{ user: null }, { user: other }, { authError: { status: 401 } }, { membership: { data: null, error: null } }]) {
    const service = mockService(inputs);
    assert.equal((await service.loadHealthProfiles()).status, 'unauthorized');
    assert.ok(!service.calls.includes('list_health_profiles'));
  }
});

test('empty, unavailable, missing-RPC and revoked states stay distinct', async () => {
  for (const [inputs, expected] of [
    [{ response: { data: [], error: null } }, 'ready'],
    [{ authError: { retryable: true } }, 'unavailable'],
    [{ membership: { data: null, error: { code: '42501' } } }, 'unavailable'],
    [{ response: { error: { code: 'PGRST202' } } }, 'not-configured'],
    [{ response: { error: { code: 'PT403' } } }, 'unauthorized'],
    [{ response: { status: 403, error: { code: '42501' } } }, 'unauthorized'],
    [{ response: { error: { code: '42501' } } }, 'unavailable'],
  ]) assert.equal((await mockService(inputs).loadHealthProfiles()).status, expected);
});

const representativeSleepRow = {
  id: requestId, profile_id: profileA, wake_date: '2026-11-19', report_timezone: 'Asia/Shanghai',
  start_ns: '1795010400000000001', end_ns: '1795039200000000002',
  asleep_ns: '25200000000000', rem_ns: '3600000000000', rem_status: 'partial',
};

test('sleep reads pass exactly the selected UUID after successful authorization and preserve A/B scope', async () => {
  const service = mockService({ sleepResponse: id => ({
    data: id === profileA ? [representativeSleepRow] : [{
      ...representativeSleepRow, profile_id: profileB, report_timezone: 'UTC',
      asleep_ns: null, rem_ns: null, rem_status: 'missing',
    }],
    error: null,
  }) });
  const sequence = [];
  for (const id of [profileA, profileB, profileA]) {
    const { sleep } = await service.loadHealthProfiles(id);
    assert.equal(sleep.profileId, id);
    assert.equal(sleep.result.status, 'ready');
    sequence.push(sleep.result.records[0]);
  }
  assert.deepEqual(sequence[0], sequence[2]);
  assert.equal(sequence[0].asleep, '7 小时 0 分钟');
  assert.equal(sequence[0].rem, '1 小时 0 分钟（不完整）');
  assert.equal(sequence[1].asleep, '数据缺失');
  assert.equal(sequence[1].rem, '数据缺失');
  assert.notEqual(sequence[0].timeRange, sequence[1].timeRange);
  const baseOrder = ['client', 'getUser', 'authorized_users', 'user_id', ['user_id', owner], 'list_health_profiles'];
  assert.deepEqual(service.calls, [profileA, profileB, profileA].flatMap(id => [...baseOrder, ['list_health_sleep_records', id]]));

  for (const invalid of [undefined, otherProfile, [profileA, profileB], 'invalid', '']) {
    const denied = mockService({ sleepResponse: () => { throw new Error('Unexpected sleep call'); } });
    assert.equal((await denied.loadHealthProfiles(invalid)).sleep, undefined);
    assert.deepEqual(denied.calls, baseOrder);
  }
  for (const inputs of [{ user: null }, { user: other }, { membership: { data: null, error: null } }]) {
    const denied = mockService(inputs);
    assert.equal((await denied.loadHealthProfiles(profileA)).status, 'unauthorized');
    assert.ok(!denied.calls.includes('list_health_profiles'));
  }
});

test('sleep results distinguish empty, unauthorized, missing function and backend failures', async () => {
  for (const [response, expected] of [
    [{ data: [], error: null }, 'ready'],
    [{ error: { code: 'PT403' } }, 'unauthorized'],
    [{ status: 401, error: { code: 'PGRST301' } }, 'unauthorized'],
    [{ status: 403, error: { code: '42501' } }, 'unauthorized'],
    [{ error: { code: 'PGRST202' } }, 'not-configured'],
    [{ error: { code: '42501' } }, 'unavailable'],
    [{ error: { code: 'PT409' } }, 'unavailable'],
    [{ data: null, error: null }, 'unavailable'],
    [{ data: [{ ...representativeSleepRow, profile_id: profileB }], error: null }, 'unavailable'],
    [{ data: [{ ...representativeSleepRow, report_timezone: 'UTC' }], error: null }, 'unavailable'],
    [{ data: [{ ...representativeSleepRow, start_ns: Number(representativeSleepRow.start_ns) }], error: null }, 'unavailable'],
  ]) {
    const service = mockService({ sleepResponse: () => response });
    const { status, sleep } = await service.loadHealthProfiles(profileA);
    assert.equal(status, 'ready');
    assert.equal(sleep.result.status, expected);
    if (expected === 'ready') assert.equal(sleep.result.records.length, 0);
  }
});

function renderLink(props) {
  const attributes = { ...props };
  delete attributes.prefetch;
  delete attributes.onNavigate;
  return React.createElement('a', attributes);
}

test('the real profile view selects only an allowed ID and submits a fresh GET for each switch', () => {
  const { HealthProfilesView } = loadTs('src/features/health/health-profiles-view.tsx', {
    'next/link': renderLink, 'next/navigation': { useRouter: () => ({}) }, './health.css': {},
  }, { react: true });
  const render = (requestedId, result = { status: 'ready', profiles: rows }, view = 'overview') =>
    renderToStaticMarkup(React.createElement(HealthProfilesView, { view, result, requestedId }));
  assert.match(render(), /<h2>选择健康档案<\/h2>/);
  assert.doesNotMatch(render(), /aria-pressed="true"|暂无睡眠记录/);
  assert.match(render(undefined, undefined, 'settings'), /<h2>选择健康档案<\/h2>/);
  assert.doesNotMatch(render(undefined, undefined, 'settings'), /aria-pressed="true"|分享与同步状态/);
  const overviewB = render(profileB);
  assert.ok(overviewB.includes(`href="/profile?profile=${profileB}"`));
  const settings = render(profileB, undefined, 'settings');
  assert.ok(settings.includes(`href="/?profile=${profileB}"`));
  assert.match(settings, /<h2>测试档案乙<\/h2>/);
  assert.match(settings, /action="\/profile" method="get"/);
  const active = settings.match(/<button [^>]*aria-pressed="true"[^>]*>/g);
  assert.equal(active?.length, 1);
  assert.match(active[0], /name="profile"/);
  assert.match(active[0], new RegExp(`value="${profileB}"`));
  assert.doesNotMatch(settings, /<h2>测试档案甲<\/h2>|清空模拟记录|type="checkbox"/);
  for (const id of [otherProfile, [profileA, profileB], '']) {
    for (const view of ['overview', 'settings']) {
      const html = render(id, undefined, view);
      assert.match(html, /该档案不可用/);
      assert.doesNotMatch(html, /aria-pressed="true"|分享与同步状态/);
    }
  }
  assert.ok(render('').includes('href="/profile?profile="'));
  assert.ok(render([profileA, profileB]).includes(`href="/profile?profile=${profileA}&amp;profile=${profileB}"`));
  assert.ok(render('x&profile=y').includes('href="/profile?profile=x%26profile%3Dy"'));
  assert.match(render(undefined, { status: 'ready', profiles: [] }), /暂无健康档案/);
  assert.match(render(undefined, { status: 'unauthorized' }), /无权查看健康档案/);
  assert.match(render(undefined, { status: 'unavailable' }), /健康档案暂时无法读取/);
  assert.match(render(otherProfile, { status: 'ready', profiles: [] }), /无权查看该档案/);
  const overview = (result, requestedId = profileA) =>
    render(requestedId, { status: 'ready', profiles: rows, sleep: { profileId: profileA, result } });
  const ready = { status: 'ready', records: [{
    id: requestId, wakeDate: '2026-11-19', timeRange: '23:20 – 07:20', asleep: '7 小时 0 分钟', rem: '数据缺失',
  }] };
  assert.match(overview(ready), /<time dateTime="2026-11-19">2026-11-19<\/time>/i);
  assert.match(overview(ready), /7 小时 0 分钟/);
  assert.doesNotMatch(overview(ready, profileB), /7 小时 0 分钟|暂无睡眠记录/);
  assert.match(overview({ status: 'ready', records: [] }), /暂无睡眠记录/);
  for (const [status, text] of [
    ['unauthorized', /无权查看该档案的睡眠记录/],
    ['not-configured', /睡眠读取接口尚未启用/],
    ['unavailable', /暂时无法读取睡眠记录/],
  ]) {
    assert.match(overview({ status }), text);
    assert.doesNotMatch(overview({ status }), /暂无睡眠记录|模拟/);
  }
});

test('pending profile navigation replaces the previous sleep rows and keeps the target on health links', () => {
  const { HealthProfilesView } = loadTs('src/features/health/health-profiles-view.tsx', {
    react: { ...React, useState: () => [profileB], useTransition: () => [true] },
    'next/link': renderLink, 'next/navigation': { useRouter: () => ({}) }, './health.css': {},
  }, { react: true });
  const html = renderToStaticMarkup(React.createElement(HealthProfilesView, {
    view: 'overview', requestedId: profileA,
    result: { status: 'ready', profiles: rows, sleep: { profileId: profileA, result: {
      status: 'ready', records: [{ id: requestId, wakeDate: '2026-11-19', timeRange: '23:20 – 07:20', asleep: '7 小时 0 分钟', rem: '数据缺失' }],
    } } },
  }));
  assert.match(html, /role="status">正在加载健康档案/);
  assert.doesNotMatch(html, /2026-11-19|7 小时 0 分钟|测试档案甲/);
  assert.ok(html.includes(`href="/profile?profile=${profileB}"`));
  assert.match(html, new RegExp(`value="${profileB}" aria-pressed="true"`));
  assert.equal((html.match(/name="profile"/g) ?? []).length, 2);
});

test('the independent shell links only to supported health pages', () => {
  const { HealthShell } = loadTs('src/features/health/health-shell.tsx', {
    'next/link': renderLink,
    './health.css': {},
  }, { react: true });
  const html = renderToStaticMarkup(React.createElement(HealthShell, { view: 'overview', footer: '记录' }, '健康首页内容'));
  assert.match(html, /href="\/"[^>]+aria-current="page"/);
  assert.match(html, /href="\/profile"/);
  assert.match(html, /健康首页内容/);
  assert.match(html, /Our Little Health/);
  assert.doesNotMatch(html, /Our Little World|href="\/(?:albums|diary|letters|photos|health)/i);
});

test('the test route reloads real profiles for each selection and keeps the offline mode separate', async () => {
  const Live = () => null;
  let testEnvironment = true;
  let connections = 0;
  const connectionsAtModeCheck = [];
  const loads = [];
  const { HealthRoute } = loadTs('src/features/health/health-route.tsx', {
    'server-only': {},
    'next/server': { connection: async () => { connections++; } },
    '@/features/auth/actions': { logout: async () => {} },
    './health-profiles-view': { HealthProfilesView: Live },
    './profile-service': {
      isHealthProfilesEnabled: () => {
        connectionsAtModeCheck.push(connections);
        return testEnvironment;
      },
      loadHealthProfiles: async id => { loads.push(id); return { status: 'ready', profiles: rows }; },
    },
  }, { react: true });
  for (const [view, id] of [['overview', undefined], ['overview', profileA], ['overview', profileB], ['settings', profileA]]) {
    const page = await HealthRoute({ view, searchParams: Promise.resolve({ profile: id }) });
    assert.equal(page.type, Live);
    assert.equal(page.props.requestedId, id);
  }
  testEnvironment = false;
  const page = await HealthRoute({ view: 'overview', searchParams: Promise.resolve({}) });
  assert.equal(page.type, Live);
  assert.equal(page.props.result.status, 'not-configured');
  assert.deepEqual(connectionsAtModeCheck, [1, 2, 3, 4, 5]);
  assert.deepEqual(loads, [undefined, profileA, profileB, undefined]);
});

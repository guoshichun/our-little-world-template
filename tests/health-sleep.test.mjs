import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { loadTs } from './helpers/load-ts.mjs';

const model = loadTs('src/features/health/sleep-model.ts');
const demo = loadTs('tests/fixtures/sleep-demo/demo-data.ts');
const profiles = loadTs('tests/fixtures/sleep-demo/profile-model.ts');
const minute = BigInt('60000000000');
const opt = { timezone: 'Asia/Shanghai', endingOn: '2025-02-18' };
const sample = (stage, start = '2025-02-17T23:00:00+08:00', end = '2025-02-18T00:00:00+08:00', extra = {}) => ({ startAt: start, endAt: end, stage, source: null, timezone: 'Asia/Shanghai', sampleId: null, ...extra });
const analyze = (samples, options = {}) => model.analyzeSleep(samples, { ...opt, ...options });

test('health: overnight sleep is one episode assigned to its end date', () => {
  const out = analyze([sample('core', undefined, '2025-02-18T07:00:00+08:00')]);
  assert.equal(out.episodes.length, 1); assert.equal(out.episodes[0].wakeDate, '2025-02-18');
  assert.equal(out.episodes[0].totals.asleep, BigInt(480) * minute);
});
test('health: in-bed, awake and unknown never inflate total sleep', () => {
  const out = analyze([sample('inBed', undefined, '2025-02-18T07:00:00+08:00'), sample('core'), sample('deep', '2025-02-18T00:00:00+08:00', '2025-02-18T01:00:00+08:00'), sample('rem', '2025-02-18T01:00:00+08:00', '2025-02-18T02:00:00+08:00'), sample('awake', '2025-02-18T02:00:00+08:00', '2025-02-18T03:00:00+08:00'), sample('unknown', '2025-02-18T03:00:00+08:00', '2025-02-18T04:00:00+08:00')]);
  assert.equal(out.totals.asleep, BigInt(180) * minute); assert.equal(out.totals.inBed, BigInt(480) * minute);
  assert.equal(out.totals.awake, BigInt(60) * minute); assert.equal(out.totals.unknown, BigInt(60) * minute);
});
test('health: resending a stable ID and ID-less samples is idempotent', () => {
  for (const s of [sample('core'), sample('core', undefined, undefined, { sampleId: 'synthetic-id' })]) {
    const out = analyze([s, { ...s }, { ...s }]); assert.equal(out.acceptedCount, 1);
    assert.equal(out.totals.asleep, BigInt(60) * minute); assert.equal(out.issues.filter(i => i.code === 'duplicate').length, 2);
  }
});
test('health: changed payload for one source and ID excludes both revisions', () => {
  const out = analyze([sample('core', undefined, undefined, { sampleId: 'synthetic-id' }), sample('deep', undefined, undefined, { sampleId: 'synthetic-id' })]);
  assert.equal(out.acceptedCount, 0); assert.ok(out.issues.some(i => i.code === 'id-conflict'));
});
test('health: identical stages on overlapping intervals use their union', () => {
  const out = analyze([sample('core', undefined, '2025-02-18T01:00:00+08:00'), sample('core', '2025-02-18T00:00:00+08:00', '2025-02-18T02:00:00+08:00')]);
  assert.equal(out.totals.asleep, BigInt(180) * minute); assert.equal(out.totals.conflict, BigInt(0));
});
test('health: competing sleep stages exclude exactly the overlap', () => {
  const out = analyze([sample('core', undefined, '2025-02-18T01:00:00+08:00'), sample('deep', '2025-02-18T00:00:00+08:00', '2025-02-18T02:00:00+08:00')]);
  assert.equal(out.totals.asleep, BigInt(120) * minute); assert.equal(out.totals.conflict, BigInt(60) * minute);
});
test('health: awake conflicts with sleep; in-bed does not', () => {
  const out = analyze([sample('core'), sample('awake'), sample('inBed')]);
  assert.equal(out.totals.asleep, BigInt(0)); assert.equal(out.totals.awake, BigInt(0));
  assert.equal(out.totals.conflict, BigInt(60) * minute); assert.equal(out.totals.inBed, BigInt(60) * minute);
});
test('health: half-open intervals touching at one endpoint never conflict', () => {
  const out = analyze([sample('core'), sample('deep', '2025-02-18T00:00:00+08:00', '2025-02-18T01:00:00+08:00')]);
  assert.equal(out.totals.asleep, BigInt(120) * minute); assert.equal(out.totals.conflict, BigInt(0));
});
test('health: different sources are not silently added; explicit source selection is supported', () => {
  const data = [sample('core', undefined, undefined, { source: 'synthetic-a', sampleId: 'same-id' }), sample('deep', undefined, undefined, { source: 'synthetic-b', sampleId: 'same-id' })];
  assert.equal(analyze(data).totals.conflict, BigInt(60) * minute);
  const selected = analyze(data, { source: 'synthetic-a' });
  assert.equal(selected.totals.asleep, BigInt(60) * minute); assert.equal(selected.excludedSources, 1);
});
test('health: unknown source stays unknown, without inventing a Watch identity', () => {
  const out = analyze([sample('core')]); assert.equal(out.samples[0].source, null);
  assert.ok(out.issues.some(i => i.code === 'unknown-source'));
});
test('health: unknown stage stays verbatim and is excluded, detailed intervals take precedence', () => {
  const raw = sample('unrecognised-stage', undefined, '2025-02-18T02:00:00+08:00');
  const out = analyze([raw, sample('deep')]); assert.equal(out.samples[0].stage, 'unrecognised-stage');
  assert.equal(out.totals.asleep, BigInt(60) * minute); assert.equal(out.totals.unknown, BigInt(120) * minute);
});
test('health: unknown-only or empty nights stay missing in the seven-day trend', () => {
  for (const data of [[], [sample('unknown')], [sample('inBed')], [sample('awake')]]) {
    const out = analyze(data); assert.equal(out.days.length, 7); assert.equal(out.days.at(-1).asleepNs, null);
  }
});
test('health: 500-nanosecond samples preserve precision and raw timestamps', () => {
  const raw = sample('core', '2025-02-17T23:00:00.000000100+08:00', '2025-02-17T23:00:00.000000600+08:00');
  const out = analyze([raw]); assert.equal(out.totals.asleep, BigInt(500)); assert.equal(out.samples[0].startAt, raw.startAt);
});
test('health: seconds aggregate before presentation rounding', () => {
  const data = [0, 20, 40].map((second, i) => sample('core', `2025-02-17T23:00:${String(second).padStart(2, '0')}Z`, i === 2 ? '2025-02-17T23:01:00Z' : `2025-02-17T23:00:${String(second + 20).padStart(2, '0')}Z`));
  const out = analyze(data); assert.equal(out.totals.asleep, minute); assert.equal(model.formatDuration(out.totals.asleep), '0 小时 1 分钟');
});
test('health: equivalent UTC instants with different explicit offsets deduplicate', () => {
  const out = analyze([sample('core'), sample('core', '2025-02-17T15:00:00Z', '2025-02-17T16:00:00Z')]);
  assert.equal(out.acceptedCount, 1); assert.equal(out.totals.asleep, BigInt(60) * minute);
});
test('health: report timezone changes end date, never elapsed duration', () => {
  const data = [sample('core', undefined, '2025-02-18T07:00:00+08:00')];
  const sh = analyze(data), ny = analyze(data, { timezone: 'America/New_York' });
  assert.equal(sh.episodes[0].wakeDate, '2025-02-18'); assert.equal(ny.episodes[0].wakeDate, '2025-02-17');
  assert.equal(sh.totals.asleep, ny.totals.asleep);
});
test('health: spring DST counts actual elapsed time, not wall-clock subtraction', () => {
  const out = analyze([sample('core', '2025-03-09T01:30:00-05:00', '2025-03-09T03:30:00-04:00', { timezone: 'America/New_York' })], { timezone: 'America/New_York', endingOn: '2025-03-09' });
  assert.equal(out.totals.asleep, BigInt(60) * minute); assert.equal(out.days.at(-1).date, '2025-03-09');
  assert.equal(new Set(Array.from(out.days, d => d.date)).size, 7);
});
test('health: fall DST includes the repeated hour', () => {
  const out = analyze([sample('core', '2025-11-02T01:30:00-04:00', '2025-11-02T01:30:00-05:00', { timezone: 'America/New_York' })]);
  assert.equal(out.totals.asleep, BigInt(60) * minute);
});
test('health: invalid dates, naive timestamps and excessive precision are rejected', () => {
  for (const start of ['2025-02-30T23:00:00Z', '2025-02-17T23:00:00', '2025-02-17T24:00:00Z', '2025-02-17T23:00:00.1234567890Z', '2025-02-17T23:00:00+14:01']) assert.throws(() => model.parseInstant(start));
  for (const data of [[sample('core', undefined, '2025-02-17T22:00:00+08:00')], [sample('core', undefined, undefined, { timezone: 'Invalid/Zone' })]]) assert.equal(analyze(data).acceptedCount, 0);
  assert.throws(() => analyze([], { timezone: 'Invalid/Zone' })); assert.throws(() => model.assertTimezone(undefined));
});
test('health: long gaps produce separate episodes, with naps counted once per end date', () => {
  const out = analyze([sample('core', '2025-02-17T22:30:00+08:00', '2025-02-17T23:30:00+08:00'), sample('deep', '2025-02-18T13:00:00+08:00', '2025-02-18T14:00:00+08:00')]);
  assert.equal(out.episodes.length, 2); assert.equal(out.days.at(-1).asleepNs, BigInt(60) * minute);
  assert.equal(out.days.at(-2).asleepNs, BigInt(60) * minute);
});
test('health: same-day overnight and nap are combined only in daily trend', () => {
  const out = analyze([sample('core', undefined, '2025-02-18T07:00:00+08:00'), sample('deep', '2025-02-18T13:00:00+08:00', '2025-02-18T14:00:00+08:00')]);
  assert.equal(out.episodes.length, 2); assert.equal(out.days.at(-1).asleepNs, BigInt(540) * minute);
});
test('health: unrecorded gaps are not inferred as awake', () => {
  const out = analyze([sample('core'), sample('rem', '2025-02-18T00:30:00+08:00', '2025-02-18T01:00:00+08:00')]);
  assert.equal(out.episodes.length, 1); assert.equal(out.episodes[0].totals.unrecorded, BigInt(30) * minute); assert.equal(out.totals.awake, BigInt(0));
});
test('health: reported duration is advisory and does not replace precise timestamps', () => {
  const out = analyze([sample('core', undefined, undefined, { reportedDurationMinutes: 999 })]);
  assert.equal(out.totals.asleep, BigInt(60) * minute); assert.ok(out.issues.some(i => i.code === 'duration-mismatch'));
});
test('health: analysis is immutable and independent of input ordering', () => {
  const data = Object.freeze([Object.freeze(sample('core')), Object.freeze(sample('deep', '2025-02-18T00:00:00+08:00', '2025-02-18T01:00:00+08:00'))]);
  const original = JSON.stringify(data); assert.equal(analyze(data).totals.asleep, analyze([...data].reverse()).totals.asleep); assert.equal(JSON.stringify(data), original);
});
test('health: all seven fixture totals are synthetic, deterministic, and have no verified source', () => {
  const data = demo.demoSamples(), out = model.analyzeSleep(data, { ...opt, endingOn: demo.DEMO_ENDING_ON });
  assert.equal(out.days.map(d => Number(d.asleepNs / minute)).join(','), '425,402,451,492,418,438,466');
  assert.ok(data.every(s => s.source === null && s.sampleId.startsWith('fictional-')));
  assert.equal(out.issues.filter(i => i.code === 'duplicate').length, 1);
});
test('health: pages render explicit offline labels without a server or credentials', () => {
  const Link = props => { const attributes = { ...props }; delete attributes.prefetch; return React.createElement('a', attributes); };
  const { HealthApp } = loadTs('tests/fixtures/sleep-demo/health-app.tsx', { './health.css': {}, 'next/link': Link }, { react: true, allowModules: ['@radix-ui/react-slot', 'class-variance-authority', 'clsx', 'tailwind-merge'] });
  for (const view of ['overview', 'settings']) {
    const html = renderToStaticMarkup(React.createElement(HealthApp, { view }));
    assert.match(html, /虚构|离线/); assert.match(html, /未启用/); assert.match(html, /未确认/);
    assert.doesNotMatch(html, /<form|https?:\/\/[^" ]*supabase/);
  }
});
function renderTrend(samples) {
  const Link = props => { const attributes = { ...props }; delete attributes.prefetch; return React.createElement('a', attributes); };
  const { HealthApp } = loadTs('tests/fixtures/sleep-demo/health-app.tsx', {
    './health.css': {}, 'next/link': Link,
  }, { react: true, allowModules: ['@radix-ui/react-slot', 'class-variance-authority', 'clsx', 'tailwind-merge'] });
  const datasets = demo.demoProfileDatasets();
  const scoped = samples.map(s => ({ ...s, profile_id: demo.DEMO_PROFILE_A, device_id: null }));
  datasets[0] = { ...datasets[0], samples: { complete: scoped, missing: scoped, conflict: scoped, empty: [] } };
  const initialDemoState = profiles.createHealthDemoState(datasets, demo.DEMO_ENDING_ON);
  const html = renderToStaticMarkup(React.createElement(HealthApp, { view: 'overview', initialDemoState }));
  return {
    html,
    buttons: html.match(/<button\b[^>]*class="health-bar-button[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [],
    table: html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] || '',
  };
}

test('health trend: missing days have no bars, retain labels and selection, and use dashes in the table', () => {
  const { buttons, table } = renderTrend([]);
  assert.equal(buttons.length, 7);
  assert.equal(buttons.filter(b => b.includes('aria-pressed="true"')).length, 1);
  for (const button of buttons) {
    assert.doesNotMatch(button, /class="health-bar(?:\s|")/);
    assert.match(button, /class="health-bar-well"/);
    assert.match(button, /class="health-bar-date"/);
    assert.match(button, /class="health-bar-value">—<\/span>/);
  }
  assert.equal((table.match(/aria-label="没有有效睡眠记录">—<\/span>/g) || []).length, 7);
  assert.doesNotMatch(table, /0 小时/);
});

test('health trend: mixed dates draw only valid bars and preserve duration', () => {
  const { buttons, table } = renderTrend([sample('core', '2025-02-21T23:00:00+08:00', '2025-02-22T07:00:00+08:00')]);
  assert.equal(buttons.length, 7);
  assert.equal(buttons.filter(b => /class="health-bar(?:\s|")/.test(b)).length, 1);
  assert.equal(buttons.filter(b => b.includes('class="health-bar-value">—')).length, 6);
  assert.match(buttons[5], /class="health-bar-value">8\.0h/);
  assert.match(buttons[6], /aria-pressed="true"/);
  assert.doesNotMatch(buttons[6], /class="health-bar(?:\s|")/);
  assert.match(table, /8 小时 0 分钟/);
  assert.equal((table.match(/aria-label="没有有效睡眠记录">—<\/span>/g) || []).length, 6);
});

const remSample = (stage, start = '2025-02-22T23:00:00+08:00', end = '2025-02-23T00:00:00+08:00') => sample(stage, start, end);
function remReport(samples) {
  const analysis = model.analyzeSleep(samples, { timezone: 'Asia/Shanghai', endingOn: demo.DEMO_ENDING_ON });
  const episode = analysis.days.at(-1).episodes[0];
  const cell = renderTrend(samples).html.match(/REM<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1];
  assert.ok(cell, 'REM cell should render for this record');
  return { analysis, episode, cell, summary: model.getRemSummary(episode) };
}

test('health REM: complete stages display confirmed duration without losing raw precision', () => {
  const samples = [remSample('rem', '2025-02-22T23:59:30.123456789+08:00', '2025-02-23T00:00:30.123456789+08:00')];
  const before = JSON.stringify(samples);
  const { episode, summary, cell } = remReport(samples);
  assert.equal(summary.status, 'complete'); assert.equal(summary.durationNs, minute);
  assert.equal(episode.totals.rem, minute); assert.match(cell, /0 小时 1 分钟/);
  assert.doesNotMatch(cell, /数据缺失|数据不完整/); assert.equal(JSON.stringify(samples), before);
});

test('health REM: fully classified record with no REM can explicitly display zero', () => {
  const { summary, cell } = remReport([remSample('core'), remSample('deep', '2025-02-23T00:00:00+08:00', '2025-02-23T01:00:00+08:00')]);
  assert.equal(summary.status, 'complete'); assert.equal(summary.durationNs, BigInt(0));
  assert.match(cell, /0 小时 0 分钟/); assert.doesNotMatch(cell, /数据缺失|数据不完整/);
});

test('health REM: entirely missing REM is absent data, never inferred from unknown stages', () => {
  for (const samples of [[remSample('unknown')], [remSample('core'), remSample('unavailable-stage', '2025-02-23T00:00:00+08:00', '2025-02-23T01:00:00+08:00')]]) {
    const { episode, summary, cell } = remReport(samples);
    assert.equal(episode.totals.rem, BigInt(0)); assert.equal(episode.totals.unknown, BigInt(60) * minute);
    assert.equal(summary.status, 'missing'); assert.equal(summary.durationNs, null);
    assert.match(cell, /—/); assert.match(cell, /数据缺失/); assert.doesNotMatch(cell, /0 小时/);
  }
});

test('health REM: partially missing stages show only confirmed REM with an incomplete label', () => {
  const { episode, summary, cell } = remReport([remSample('rem'), remSample('unknown', '2025-02-23T00:00:00+08:00', '2025-02-23T01:00:00+08:00')]);
  assert.equal(episode.totals.asleep, BigInt(60) * minute); assert.equal(episode.totals.unknown, BigInt(60) * minute);
  assert.equal(summary.status, 'partial'); assert.equal(summary.durationNs, BigInt(60) * minute);
  assert.match(cell, /1 小时 0 分钟/); assert.match(cell, /数据不完整/); assert.match(cell, /仅已确认时长/);
});

test('health REM: known REM resolves overlapping unknown intervals without double counting', () => {
  const known = remSample('rem');
  const covered = remReport([known, remSample('unknown', '2025-02-22T23:15:00+08:00', '2025-02-22T23:45:00+08:00')]);
  assert.equal(covered.episode.totals.rem, BigInt(60) * minute); assert.equal(covered.episode.totals.unknown, BigInt(0));
  assert.equal(covered.summary.status, 'complete'); assert.doesNotMatch(covered.cell, /数据缺失|数据不完整/);
  const extended = remReport([known, remSample('unknown', '2025-02-22T23:30:00+08:00', '2025-02-23T00:30:00+08:00')]);
  assert.equal(extended.episode.totals.rem, BigInt(60) * minute); assert.equal(extended.episode.totals.unknown, BigInt(30) * minute);
  assert.equal(extended.summary.status, 'partial'); assert.match(extended.cell, /数据不完整/);
});

test('health REM: multiple segments across midnight aggregate before rounding and stay record scoped', () => {
  const samples = [
    remSample('unknown', '2025-02-21T23:00:00+08:00', '2025-02-22T01:00:00+08:00'),
    remSample('rem', '2025-02-22T23:59:40.000000100+08:00', '2025-02-23T00:00:00.000000100+08:00'),
    remSample('core', '2025-02-23T00:00:00.000000100+08:00', '2025-02-23T00:00:20.000000100+08:00'),
    remSample('rem', '2025-02-23T00:00:20.000000100+08:00', '2025-02-23T00:00:40.000000100+08:00'),
  ];
  const { analysis, episode, summary, cell } = remReport(samples);
  assert.equal(analysis.episodes.length, 2); assert.equal(episode.wakeDate, '2025-02-23');
  assert.equal(summary.status, 'complete'); assert.equal(summary.durationNs, BigInt('40000000000'));
  assert.equal(episode.totals.asleep, minute); assert.match(cell, /0 小时 1 分钟/);
  assert.doesNotMatch(cell, /数据不完整/); assert.equal(analysis.samples[1].startAt, samples[1].startAt);
});

test('health REM: conflicts and unrecorded gaps prevent a misleading complete or zero value', () => {
  const cases = [
    [remSample('core'), remSample('deep')],
    [remSample('core'), remSample('core', '2025-02-23T00:30:00+08:00', '2025-02-23T01:00:00+08:00')],
    [remSample('rem'), remSample('core', '2025-02-23T00:30:00+08:00', '2025-02-23T01:00:00+08:00')],
    [remSample('rem'), remSample('awake', '2025-02-22T23:30:00+08:00', '2025-02-23T00:00:00+08:00')],
  ];
  for (const samples of cases) {
    const { episode, summary, cell } = remReport(samples);
    assert.notEqual(summary.status, 'complete');
    assert.equal(summary.durationNs, episode.totals.rem > BigInt(0) ? episode.totals.rem : null);
    assert.match(cell, /数据缺失|数据不完整/); assert.doesNotMatch(cell, /0 小时 0 分钟/);
  }
});

test('health REM: the four offline scenarios keep the seven-day trend missing-data contract', () => {
  for (const scenario of ['complete', 'missing', 'conflict', 'empty']) {
    const samples = demo.demoSamples(scenario), { html, buttons, table } = renderTrend(samples);
    const missing = scenario === 'empty';
    assert.equal(buttons.length, 7);
    assert.equal(buttons.filter(b => /class="health-bar(?:\s|")/.test(b)).length, missing ? 0 : 7);
    assert.equal(buttons.filter(b => b.includes('class="health-bar-value">—')).length, missing ? 7 : 0);
    assert.equal(buttons.filter(b => b.includes('class="health-bar-well"')).length, 7);
    assert.equal(buttons.filter(b => b.includes('class="health-bar-date"')).length, 7);
    assert.equal(buttons.filter(b => b.includes('aria-pressed="true"')).length, 1);
    assert.equal((table.match(/aria-label="没有有效睡眠记录">—<\/span>/g) || []).length, missing ? 7 : 0);
    if (missing) { assert.match(html, /这一天还没有睡眠样本/); assert.doesNotMatch(table, /0 小时/); }
    else if (scenario === 'missing') { assert.match(remReport(samples).cell, /—[\s\S]*数据缺失/); }
    else if (scenario === 'conflict') { assert.match(remReport(samples).cell, /数据不完整/); }
    else { assert.doesNotMatch(remReport(samples).cell, /数据缺失|数据不完整/); }
  }
});

test('health: module boundaries contain no remote client, credentials, storage or uploads', () => {
  for (const file of ['tests/fixtures/sleep-demo/health-app.tsx', 'src/features/health/sleep-model.ts',
    'tests/fixtures/sleep-demo/demo-data.ts', 'tests/fixtures/sleep-demo/profile-model.ts']) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /fetch\s*\(|createClient\s*\(|createSupabase|localStorage|process\.env|service_role|supabase-js/);
  }
});

const A = demo.DEMO_PROFILE_A, B = demo.DEMO_PROFILE_B;
const makeProfileState = () => profiles.createHealthDemoState(demo.demoProfileDatasets(), demo.DEMO_ENDING_ON);
const profileAnalysis = (state, id) => {
  const data = profiles.requireProfile(state.datasets, id), view = state.views[id];
  return profiles.analyzeProfileSleep(data.samples[view.scenario], id, { timezone: view.timezone, endingOn: demo.DEMO_ENDING_ON });
};
const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
function renderProfileState(initialDemoState) {
  const Link = props => { const attributes = { ...props }; delete attributes.prefetch; return React.createElement('a', attributes); };
  const { HealthApp } = loadTs('tests/fixtures/sleep-demo/health-app.tsx', { './health.css': {}, 'next/link': Link }, { react: true, allowModules: ['@radix-ui/react-slot', 'class-variance-authority', 'clsx', 'tailwind-merge'] });
  return renderToStaticMarkup(React.createElement(HealthApp, { view: 'overview', initialDemoState }));
}

test('health profiles: two fictional identities scope samples, records, stages, dates, devices and sources', () => {
  const state = makeProfileState(); assert.notEqual(A, B);
  for (const data of state.datasets) {
    const id = data.profile.profile_id, result = profileAnalysis(state, id);
    assert.ok(Object.values(data.samples).flat().every(s => s.profile_id === id));
    assert.ok(data.devices.every(d => d.profile_id === id)); assert.ok(data.sources.every(s => s.profile_id === id));
    assert.ok(result.samples.every(s => s.profile_id === id)); assert.equal(result.totals.profile_id, id);
    assert.ok(result.episodes.every(e => e.profile_id === id && e.totals.profile_id === id && e.segments.every(s => s.profile_id === id)));
    assert.ok(result.days.every(d => d.profile_id === id && d.episodes.every(e => e.profile_id === id)));
  }
  assert.equal(profileAnalysis(state, A).days.map(d => d.asleepNs / minute).join(','), '425,402,451,492,418,438,466');
  assert.equal(profileAnalysis(state, B).days.map(d => d.asleepNs === null ? 'missing' : d.asleepNs / minute).join(','), '367,485,409,missing,452,381,431');
});

test('health profiles: A to B to A restores the original analysis and never mutates raw data', () => {
  let state = makeProfileState(); const before = json(state.datasets), original = json(profileAnalysis(state, A));
  state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: B });
  assert.equal(state.selected_profile_id, B); assert.notEqual(json(profileAnalysis(state, B)), original);
  state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: A });
  assert.equal(json(profileAnalysis(state, A)), original); assert.equal(json(state.datasets), before);
});

test('health profiles: filter before deduplication and overlap analysis even when original sample IDs collide', () => {
  const a = { ...sample('rem', undefined, undefined, { sampleId: 'same-original-id' }), profile_id: A, device_id: null };
  const b = { ...a, stage: 'deep', profile_id: B };
  for (const [id, stage] of [[A, 'rem'], [B, 'deep']]) {
    const out = profiles.analyzeProfileSleep([a, b, { ...a }, { ...b }], id, opt);
    assert.equal(out.acceptedCount, 1); assert.equal(out.totals[stage], BigInt(60) * minute);
    assert.equal(out.totals.conflict, BigInt(0)); assert.ok(!out.issues.some(i => i.code === 'id-conflict'));
  }
});

test('health profiles: date, scenario, timezone and minute-table preferences remain independent', () => {
  let state = makeProfileState();
  state = profiles.healthDemoReducer(state, { type: 'view', profile_id: A, patch: { chosen: '2025-02-17', scenario: 'missing', timezone: 'Europe/London', tableOpen: true } });
  state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: B });
  assert.equal(state.views[B].chosen, '2025-02-23'); assert.equal(state.views[B].scenario, 'complete'); assert.equal(state.views[B].tableOpen, false);
  state = profiles.healthDemoReducer(state, { type: 'view', profile_id: B, patch: { chosen: '2025-02-20', tableOpen: true } });
  assert.equal(profileAnalysis(state, B).days.find(d => d.date === state.views[B].chosen).asleepNs, null);
  state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: A });
  assert.equal(state.views[A].chosen, '2025-02-17'); assert.equal(state.views[A].scenario, 'missing'); assert.equal(state.views[A].timezone, 'Europe/London'); assert.equal(state.views[A].tableOpen, true);
});

test('health profiles: clearing A removes its samples, source and device records while preserving B exactly', () => {
  let state = makeProfileState(); const b = state.datasets[1], beforeB = json(b), beforeAnalysis = json(profileAnalysis(state, B));
  state = profiles.healthDemoReducer(state, { type: 'request_clear', profile_id: A });
  state = profiles.healthDemoReducer(state, { type: 'confirm_clear', profile_id: A });
  const cleared = profiles.requireProfile(state.datasets, A);
  assert.equal(Object.values(cleared.samples).flat().length, 0); assert.equal(cleared.devices.length, 0); assert.equal(cleared.sources.length, 0); assert.equal(cleared.updated_at, null);
  assert.ok(profileAnalysis(state, A).days.every(d => d.asleepNs === null));
  assert.equal(state.datasets[1], b); assert.equal(json(state.datasets[1]), beforeB); assert.equal(json(profileAnalysis(state, B)), beforeAnalysis);
  state = profiles.healthDemoReducer(state, { type: 'restore', profile_id: A, dataset: demo.demoProfileDataset(A) });
  assert.equal(profileAnalysis(state, A).days.at(-1).asleepNs, BigInt(466) * minute); assert.equal(json(state.datasets[1]), beforeB);
});

test('health profiles: switching cancels a pending clear and a stale confirmation cannot clear B', () => {
  let state = makeProfileState(); const before = json(state.datasets);
  state = profiles.healthDemoReducer(state, { type: 'request_clear', profile_id: A });
  state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: B });
  state = profiles.healthDemoReducer(state, { type: 'confirm_clear', profile_id: A });
  state = profiles.healthDemoReducer(state, { type: 'confirm_clear', profile_id: B });
  assert.equal(state.pending_clear_profile_id, null); assert.equal(json(state.datasets), before);
});

test('health profiles: rapid queued switches and delayed profile-scoped actions never overwrite the selected dataset', () => {
  let state = makeProfileState(); const beforeB = json(state.datasets[1]);
  for (let i = 0; i < 101; i++) state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: i % 2 ? A : B });
  state = profiles.healthDemoReducer(state, { type: 'view', profile_id: A, patch: { chosen: '2025-02-17' } });
  assert.equal(state.selected_profile_id, B); assert.equal(state.views[B].chosen, '2025-02-23'); assert.equal(json(state.datasets[1]), beforeB);
  assert.equal(profileAnalysis(state, B).days.at(-1).asleepNs, BigInt(431) * minute);
});

test('health profiles: both profiles preserve the original analyzer results in all four scenarios', () => {
  const state = makeProfileState();
  for (const data of state.datasets) for (const scenario of ['complete', 'missing', 'conflict', 'empty']) {
    const options = { timezone: 'Asia/Shanghai', endingOn: demo.DEMO_ENDING_ON };
    const original = model.analyzeSleep(data.samples[scenario], options), scoped = profiles.analyzeProfileSleep(data.samples[scenario], data.profile.profile_id, options);
    for (const stage of Object.keys(original.totals)) assert.equal(scoped.totals[stage], original.totals[stage]);
    assert.equal(scoped.days.map(d => String(d.asleepNs)).join(','), original.days.map(d => String(d.asleepNs)).join(','));
    assert.equal(scoped.issues.map(i => i.code).join(','), original.issues.map(i => i.code).join(','));
    for (const s of scoped.samples) assert.ok(data.samples[scenario].some(raw => raw.startAt === s.startAt && raw.endAt === s.endAt && raw.stage === s.stage));
  }
});

test('health profiles: rendered detail, trends, minute table, source, device and timestamp belong to the selected profile only', () => {
  for (const id of [A, B]) {
    let state = makeProfileState(); state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: id });
    const html = renderProfileState(state), own = id === A ? 'A' : 'B', other = own === 'A' ? 'B' : 'A';
    assert.match(html, new RegExp('当前档案：档案 '+own)); assert.match(html, new RegExp('虚构样本组 '+own)); assert.match(html, new RegExp('虚构设备 '+own));
    assert.doesNotMatch(html, new RegExp('虚构样本组 '+other+'|虚构设备 '+other));
    assert.equal((html.match(/data-profile-id="([^"]+)"/g) || []).every(s => s.includes(id)), true);
    const table = html.match(/<tbody>([\s\S]*?)<\/tbody>/)[1]; assert.match(table, own === 'A' ? /7 小时 46 分钟/ : /7 小时 11 分钟/);
    assert.doesNotMatch(table, own === 'A' ? /7 小时 11 分钟/ : /7 小时 46 分钟/);
    assert.match(html, own === 'A' ? /2025-02-23T08:15:00\+08:00/ : /2025-02-23T09:05:00\+08:00/);
    assert.match(html, /共同账号可查看和管理两个档案/); assert.match(html, /不提供个人隐私隔离/);
  }
});

test('health profiles: both profiles render all scenarios without regressing REM missing states or empty bars', () => {
  for (const id of [A, B]) for (const scenario of ['complete', 'missing', 'conflict', 'empty']) {
    let state = makeProfileState(); state = profiles.healthDemoReducer(state, { type: 'switch', profile_id: id });
    state = profiles.healthDemoReducer(state, { type: 'view', profile_id: id, patch: { scenario } });
    const html = renderProfileState(state), bars = (html.match(/class="health-bar"/g) || []).length, expectedBars = scenario === 'empty' ? 0 : id === A ? 7 : 6;
    assert.equal(bars, expectedBars);
    const rem = html.match(/REM<\/dt><dd>([\s\S]*?)<\/dd>/)?.[1];
    if (scenario === 'missing') { assert.match(rem, /—[\s\S]*数据缺失/); assert.doesNotMatch(rem, /0 小时/); }
    else if (scenario === 'conflict') assert.match(rem, /数据不完整/);
    else if (scenario === 'empty') { assert.equal(rem, undefined); assert.match(html, /这一天还没有睡眠样本/); }
    else assert.doesNotMatch(rem, /数据不完整|数据缺失/);
  }
});

test('health profiles: unknown targets and inconsistent dataset ownership fail without a fallback', () => {
  const state = makeProfileState();
  assert.throws(() => profiles.requireProfile(state.datasets, 'unknown'));
  assert.throws(() => profiles.healthDemoReducer(state, { type: 'switch', profile_id: 'unknown' }));
  assert.throws(() => profiles.analyzeProfileSleep([], '', opt));
  const broken = { ...state.datasets[0], devices: [{ ...state.datasets[0].devices[0], profile_id: B }] };
  assert.throws(() => profiles.requireProfile([broken], A));
  const wrongDevice = { ...state.datasets[0], samples: { ...state.datasets[0].samples, complete: [{ ...state.datasets[0].samples.complete[0], device_id: state.datasets[1].devices[0].device_id }] } };
  assert.throws(() => profiles.requireProfile([wrongDevice], A));
  assert.throws(() => profiles.healthDemoReducer(state, { type: 'restore', profile_id: A, dataset: state.datasets[1] }));
});

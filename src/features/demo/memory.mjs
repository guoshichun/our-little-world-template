const minute = BigInt("60000000000");
const owner = "11111111-1111-4111-8111-111111111111";
const partner = "22222222-2222-4222-8222-222222222222";
const pairing = "33333333-3333-4333-8333-333333333333";

const ns = iso => (BigInt(Date.parse(iso)) * BigInt(1000000)).toString();
const duration = minutes => (BigInt(minutes) * minute).toString();

function sleep(id, wakeDate, start, end, minutes) {
  return {
    record_id: id, owner_user_id: owner, wake_date: wakeDate, report_timezone: "UTC",
    start_ns: ns(start), end_ns: ns(end), asleep_ns: duration(minutes),
    rem_ns: duration(Math.round(minutes * 0.2)), deep_ns: duration(Math.round(minutes * 0.18)),
    core_ns: duration(minutes - Math.round(minutes * 0.2) - Math.round(minutes * 0.18)),
    rem_status: "complete", category: "night", source: "manual",
    start_fold: null, end_fold: null, quality_flags: [], version: 1,
  };
}

const records = [
  { id: "a1000001-0000-4000-8000-000000000001", owner_user_id: owner, kind: "note", title: "示例随记", notes: "虚构记录，只用来预览界面。", recorded_on: "2026-12-06" },
  { id: "a1000001-0000-4000-8000-000000000002", owner_user_id: owner, kind: "metric", title: "示例饮水量", notes: "虚构：大约 1.5 升。", recorded_on: "2026-12-05" },
  { id: "a1000001-0000-4000-8000-000000000003", owner_user_id: owner, kind: "symptom", title: "示例：轻微疲倦", notes: "虚构症状，不是真实病历。", recorded_on: "2026-12-04" },
  { id: "a1000001-0000-4000-8000-000000000004", owner_user_id: owner, kind: "visit", title: "示例复诊提醒", notes: "虚构备忘，没有真实医院或医生。", recorded_on: "2026-12-03" },
  { id: "a1000001-0000-4000-8000-000000000005", owner_user_id: owner, kind: "medication", title: "示例维生素", notes: "虚构名称，不能当作医嘱。", recorded_on: "2026-12-02" },
  { id: "a1000001-0000-4000-8000-000000000006", owner_user_id: partner, kind: "note", title: "示例乙分享的散步", notes: "配对方授权的虚构记录。", recorded_on: "2026-12-01" },
  { id: "a1000001-0000-4000-8000-000000000011", owner_user_id: owner, kind: "sleep", title: "示例夜间睡眠 · 12-01", notes: "虚构睡眠，7 小时 10 分。", recorded_on: "2026-12-01" },
  { id: "a1000001-0000-4000-8000-000000000012", owner_user_id: owner, kind: "sleep", title: "示例夜间睡眠 · 12-02", notes: "虚构睡眠，6 小时 40 分。", recorded_on: "2026-12-02" },
  { id: "a1000001-0000-4000-8000-000000000013", owner_user_id: owner, kind: "sleep", title: "示例夜间睡眠 · 12-03", notes: "虚构睡眠，8 小时 5 分。", recorded_on: "2026-12-03" },
  { id: "a1000001-0000-4000-8000-000000000014", owner_user_id: owner, kind: "sleep", title: "示例夜间睡眠 · 12-04", notes: "虚构睡眠，7 小时 30 分。", recorded_on: "2026-12-04" },
  { id: "a1000001-0000-4000-8000-000000000015", owner_user_id: owner, kind: "sleep", title: "示例夜间睡眠 · 12-05", notes: "虚构睡眠，6 小时 15 分。", recorded_on: "2026-12-05" },
  { id: "a1000001-0000-4000-8000-000000000016", owner_user_id: owner, kind: "sleep", title: "示例夜间睡眠 · 12-06", notes: "虚构睡眠，7 小时 55 分。", recorded_on: "2026-12-06" },
].map(row => ({ ...row, created_at: `${row.recorded_on}T12:00:00.000Z`, updated_at: `${row.recorded_on}T12:00:00.000Z`, deleted_at: null }));

const tables = {
  profiles: [
    { user_id: owner, display_name: "示例甲", created_at: "2026-01-01T00:00:00.000Z" },
    { user_id: partner, display_name: "示例乙", created_at: "2026-01-01T00:00:00.000Z" },
  ],
  pairings: [{ id: pairing, invited_by: owner, accepted_by: partner, created_at: "2026-01-02T00:00:00.000Z", ended_at: null }],
  pairing_invitations: [],
  health_records: records,
  record_share_grants: [
    { id: "b1000001-0000-4000-8000-000000000001", record_id: "a1000001-0000-4000-8000-000000000002", owner_user_id: owner, grantee_user_id: partner, pairing_id: pairing, created_at: "2026-12-05T12:00:00.000Z", revoked_at: null },
    { id: "b1000001-0000-4000-8000-000000000002", record_id: "a1000001-0000-4000-8000-000000000006", owner_user_id: partner, grantee_user_id: owner, pairing_id: pairing, created_at: "2026-12-01T12:00:00.000Z", revoked_at: null },
  ],
  health_attachments: [
    { id: "c1000001-0000-4000-8000-000000000001", owner_user_id: owner, record_id: "a1000001-0000-4000-8000-000000000001", file_name: "demo-placeholder.png", mime: "image/png", byte_size: 2048, status: "ready", created_at: "2026-12-06T12:00:00.000Z" },
  ],
  sleep_details: [
    sleep("a1000001-0000-4000-8000-000000000011", "2026-12-01", "2026-11-30T23:20:00.000Z", "2026-12-01T06:30:00.000Z", 430),
    sleep("a1000001-0000-4000-8000-000000000012", "2026-12-02", "2026-12-01T23:40:00.000Z", "2026-12-02T06:20:00.000Z", 400),
    sleep("a1000001-0000-4000-8000-000000000013", "2026-12-03", "2026-12-02T22:50:00.000Z", "2026-12-03T06:55:00.000Z", 485),
    sleep("a1000001-0000-4000-8000-000000000014", "2026-12-04", "2026-12-03T23:10:00.000Z", "2026-12-04T06:40:00.000Z", 450),
    sleep("a1000001-0000-4000-8000-000000000015", "2026-12-05", "2026-12-05T00:05:00.000Z", "2026-12-05T06:20:00.000Z", 375),
    sleep("a1000001-0000-4000-8000-000000000016", "2026-12-06", "2026-12-05T23:05:00.000Z", "2026-12-06T07:00:00.000Z", 475),
  ],
};

export const demoUser = {
  id: owner, email: "demo-a@example.com", aud: "authenticated", role: "authenticated",
  app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00.000Z",
};

class DemoQuery {
  constructor(rows) {
    this.rows = rows.map(row => ({ ...row }));
    this.filters = [];
    this.orders = [];
    this.limitCount = Infinity;
    this.single = false;
    this.head = false;
  }
  select(_columns, options = {}) { this.head = options.head === true; return this; }
  eq(key, value) { this.filters.push(row => row[key] === value); return this; }
  is(key, value) { this.filters.push(row => (row[key] ?? null) === value); return this; }
  gt(key, value) { this.filters.push(row => row[key] > value); return this; }
  gte(key, value) { this.filters.push(row => row[key] >= value); return this; }
  lte(key, value) { this.filters.push(row => row[key] <= value); return this; }
  in(key, values) { const allowed = new Set(values); this.filters.push(row => allowed.has(row[key])); return this; }
  order(key, options = {}) { this.orders.push({ key, ascending: options.ascending !== false }); return this; }
  limit(count) { this.limitCount = count; return this; }
  maybeSingle() { this.single = true; return this; }
  abortSignal() { return this; }
  retry() { return this; }
  then(resolve, reject) {
    try {
      let rows = this.rows.filter(row => this.filters.every(filter => filter(row)));
      for (const order of [...this.orders].reverse()) {
        rows.sort((left, right) => {
          if (left[order.key] === right[order.key]) return 0;
          const before = left[order.key] < right[order.key];
          return order.ascending ? (before ? -1 : 1) : (before ? 1 : -1);
        });
      }
      rows = rows.slice(0, this.limitCount);
      resolve(this.head ? { data: null, error: null, count: rows.length }
        : this.single ? { data: rows[0] ?? null, error: null, count: rows.length }
        : { data: rows, error: null, count: rows.length });
    } catch (error) { reject(error); }
  }
}

export function demoClient() {
  return {
    from(table) { return new DemoQuery(tables[table] ?? []); },
    rpc() {
      const result = { data: null, error: { code: "DEMO", message: "demo" } };
      return { abortSignal() { return result; } };
    },
  };
}

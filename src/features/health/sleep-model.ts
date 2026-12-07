/** Pure, offline sleep analysis. All original timestamps remain untouched. */
export type SleepStage = "awake" | "core" | "deep" | "rem" | "inBed" | "unknown";
export type TimelineStage = Exclude<SleepStage, "inBed"> | "conflict" | "unrecorded";

export interface SleepSample {
  startAt: string;
  endAt: string;
  /** Unrecognised input is retained, then classified as unknown. */
  stage: string;
  /** null means the exporting device has not supplied a confirmed source. */
  source: string | null;
  timezone: string;
  sampleId: string | null;
  reportedDurationMinutes?: number;
}

export interface SleepIssue {
  code: "invalid" | "duplicate" | "id-conflict" | "unknown-stage" | "unknown-source" | "duration-mismatch" | "overlap";
  sampleIndex?: number;
  message: string;
}

export interface SleepSegment {
  startNs: bigint;
  endNs: bigint;
  stage: TimelineStage;
  inBed: boolean;
}

export interface SleepTotals {
  core: bigint; deep: bigint; rem: bigint; awake: bigint; unknown: bigint;
  conflict: bigint; unrecorded: bigint; inBed: bigint; asleep: bigint;
}

export interface SleepEpisode {
  id: string;
  startNs: bigint;
  endNs: bigint;
  wakeDate: string;
  segments: SleepSegment[];
  totals: SleepTotals;
}

export interface SleepDay {
  date: string;
  /** null is absent/insufficient evidence, never a fabricated zero night. */
  asleepNs: bigint | null;
  episodes: SleepEpisode[];
}

type Normalized = { raw: SleepSample; startNs: bigint; endNs: bigint; stage: SleepStage; index: number };
const ZERO = BigInt(0);
export const NS_PER_MINUTE = BigInt("60000000000");
const NS_PER_MS = BigInt(1000000);
const NS_PER_SECOND = BigInt(1000000000);
const STAGES = new Set(["awake", "core", "deep", "rem", "inBed", "unknown"]);
const asleep = (s: string) => s === "core" || s === "deep" || s === "rem";
const compare = (a: bigint, b: bigint) => a < b ? -1 : a > b ? 1 : 0;
const max = (a: bigint, b: bigint) => a > b ? a : b;
const min = (a: bigint, b: bigint) => a < b ? a : b;

export function assertTimezone(timezone: string): void {
  if (typeof timezone !== "string" || !timezone.trim()) throw new Error("必须提供明确的 IANA 时区。");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(0); }
  catch { throw new Error("无效的 IANA 时区。"); }
}

/** RFC3339 with explicit offset, 0–9 fractional digits; no Date truncation. */
export function parseInstant(value: string): bigint {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) throw new Error("时间必须包含明确时区偏移，精度最多为纳秒。");
  const [, y, mo, d, h, mi, s, fraction = "", zone] = m;
  const day = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.getUTCFullYear() !== Number(y) || day.getUTCMonth() + 1 !== Number(mo) || day.getUTCDate() !== Number(d) || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) throw new Error("无效日期或时间。");
  const oh = zone === "Z" ? 0 : Number(zone.slice(1, 3));
  const om = zone === "Z" ? 0 : Number(zone.slice(4, 6));
  if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) throw new Error("无效时区偏移。");
  const offsetMinutes = (oh * 60 + om) * (zone.startsWith("-") ? -1 : 1);
  const seconds = Number(h) * 3600 + Number(mi) * 60 + Number(s) - offsetMinutes * 60;
  return BigInt(day.getTime()) * NS_PER_MS + BigInt(seconds) * NS_PER_SECOND + BigInt(fraction.padEnd(9, "0"));
}

export function dateAt(instant: bigint, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(Number(instant / NS_PER_MS)));
  const part = (name: string) => parts.find(p => p.type === name)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function shiftDate(date: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("无效日期。");
  const t = new Date(`${date}T12:00:00Z`);
  if (!Number.isFinite(t.getTime()) || t.toISOString().slice(0, 10) !== date) throw new Error("无效日期。");
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

export function formatClock(instant: bigint, timezone: string): string {
  return new Intl.DateTimeFormat("zh-CN", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Number(instant / NS_PER_MS)));
}

/** Conversion and rounding are presentation-only, after interval aggregation. */
export function minutesForDisplay(duration: bigint): number { return Number(duration) / Number(NS_PER_MINUTE); }
export function formatDuration(duration: bigint): string {
  const minutes = Number((duration + NS_PER_MINUTE / BigInt(2)) / NS_PER_MINUTE);
  if (duration > ZERO && minutes === 0) return "不足 1 分钟";
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

export interface RemSummary {
  durationNs: bigint | null;
  status: "complete" | "partial" | "missing";
}

/** Completeness describes this analyzed record window, not the device's entire export. */
export function getRemSummary(episode: SleepEpisode): RemSummary {
  const incomplete = episode.segments.length === 0 || episode.segments.some(s => s.stage === "unknown" || s.stage === "conflict" || s.stage === "unrecorded");
  if (!incomplete) return { durationNs: episode.totals.rem, status: "complete" };
  return episode.totals.rem > ZERO
    ? { durationNs: episode.totals.rem, status: "partial" }
    : { durationNs: null, status: "missing" };
}

function emptyTotals(): SleepTotals {
  return { core: ZERO, deep: ZERO, rem: ZERO, awake: ZERO, unknown: ZERO, conflict: ZERO, unrecorded: ZERO, inBed: ZERO, asleep: ZERO };
}

function totalsFor(segments: SleepSegment[]): SleepTotals {
  const t = emptyTotals();
  for (const s of segments) { const n = s.endNs - s.startNs; t[s.stage] += n; if (s.inBed) t.inBed += n; }
  t.asleep = t.core + t.deep + t.rem;
  return t;
}

function timeline(samples: Normalized[]): SleepSegment[] {
  const events = new Map<bigint, { add: Normalized[]; remove: Normalized[] }>();
  for (const s of samples) {
    for (const [time, kind] of [[s.startNs, "add"], [s.endNs, "remove"]] as const) {
      if (!events.has(time)) events.set(time, { add: [], remove: [] });
      events.get(time)![kind].push(s);
    }
  }
  const times = [...events.keys()].sort(compare), active = new Map<number, Normalized>(), result: SleepSegment[] = [];
  for (let i = 0; i < times.length - 1; i++) {
    const startNs = times[i], endNs = times[i + 1], e = events.get(startNs)!;
    e.remove.forEach(s => active.delete(s.index));
    e.add.forEach(s => active.set(s.index, s));
    const records = [...active.values()];
    const known = new Set(records.filter(s => s.stage !== "inBed" && s.stage !== "unknown").map(s => s.stage));
    const stage: TimelineStage = known.size > 1 ? "conflict" : known.size === 1 ? [...known][0] as TimelineStage : records.some(s => s.stage === "unknown") ? "unknown" : "unrecorded";
    result.push({ startNs, endNs, stage, inBed: records.some(s => s.stage === "inBed") });
  }
  return result;
}

export interface SleepOptions { timezone: string; endingOn: string; source?: string; episodeGapMinutes?: number }

export function analyzeSleep(input: readonly SleepSample[], options: SleepOptions) {
  assertTimezone(options.timezone);
  shiftDate(options.endingOn, 0);
  const gapMinutes = options.episodeGapMinutes ?? 90;
  if (!Number.isInteger(gapMinutes) || gapMinutes < 0 || gapMinutes > 360) throw new Error("睡眠分组间隔必须为 0–360 整数分钟。");
  const issues: SleepIssue[] = [], normalized: Normalized[] = [];
  let excludedSources = 0;
  input.forEach((raw, index) => {
    try {
      if (typeof raw.stage !== "string" || !raw.stage || !(raw.source === null || (typeof raw.source === "string" && raw.source.length > 0)) || !(raw.sampleId === null || (typeof raw.sampleId === "string" && raw.sampleId.length > 0))) throw new Error("阶段、来源或样本标识无效。");
      assertTimezone(raw.timezone);
      const startNs = parseInstant(raw.startAt), endNs = parseInstant(raw.endAt);
      if (endNs <= startNs) throw new Error("结束时间必须晚于开始时间。");
      if (options.source !== undefined && raw.source !== options.source) { excludedSources++; return; }
      const stage = STAGES.has(raw.stage) ? raw.stage as SleepStage : "unknown";
      if (stage === "unknown") issues.push({ code: "unknown-stage", sampleIndex: index, message: "未知或缺失分期不计入睡眠。" });
      if (raw.source === null) issues.push({ code: "unknown-source", sampleIndex: index, message: "设备来源未确认。" });
      if (raw.reportedDurationMinutes !== undefined && (!Number.isFinite(raw.reportedDurationMinutes) || raw.reportedDurationMinutes < 0 || Math.abs(raw.reportedDurationMinutes - minutesForDisplay(endNs - startNs)) > 1 / 60)) issues.push({ code: "duration-mismatch", sampleIndex: index, message: "报告时长与起止时间不一致，统计使用原始起止时间。" });
      normalized.push({ raw, index, startNs, endNs, stage });
    } catch (e) { issues.push({ code: "invalid", sampleIndex: index, message: e instanceof Error ? e.message : "无效样本。" }); }
  });
  const groups = new Map<string, Normalized[]>();
  for (const s of normalized) {
    const id = JSON.stringify([s.raw.source, s.raw.sampleId === null ? [s.startNs.toString(), s.endNs.toString(), s.stage] : s.raw.sampleId]);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(s);
  }
  const accepted: Normalized[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (group.some(s => s.startNs !== first.startNs || s.endNs !== first.endNs || s.stage !== first.stage)) { issues.push({ code: "id-conflict", message: "同一来源与样本标识对应不同内容，整组排除，等待修订信息。" }); continue; }
    accepted.push(first);
    group.slice(1).forEach(s => issues.push({ code: "duplicate", sampleIndex: s.index, message: "重复样本已去重。" }));
  }
  const segments = timeline(accepted);
  if (segments.some(s => s.stage === "conflict")) issues.push({ code: "overlap", message: "重叠记录存在分期冲突，冲突区间不计入睡眠。" });
  // Unknown records keep a partial window visible, without counting as sleep.
  // In-bed and awake-only spans must never join unrelated nights.
  const anchors = accepted.filter(s => asleep(s.stage) || s.stage === "unknown").sort((a, b) => compare(a.startNs, b.startNs));
  const windows: { startNs: bigint; endNs: bigint }[] = [];
  const gap = BigInt(gapMinutes) * NS_PER_MINUTE;
  for (const s of anchors) {
    const last = windows.at(-1);
    if (last && s.startNs - last.endNs <= gap) last.endNs = max(last.endNs, s.endNs);
    else windows.push({ startNs: s.startNs, endNs: s.endNs });
  }
  const episodes: SleepEpisode[] = windows.map(w => {
    const clipped = segments.filter(s => s.endNs > w.startNs && s.startNs < w.endNs).map(s => ({ ...s, startNs: max(w.startNs, s.startNs), endNs: min(w.endNs, s.endNs) }));
    return { ...w, id: w.startNs.toString(), wakeDate: dateAt(w.endNs, options.timezone), segments: clipped, totals: totalsFor(clipped) };
  });
  const days: SleepDay[] = Array.from({ length: 7 }, (_, i) => {
    const date = shiftDate(options.endingOn, i - 6), nights = episodes.filter(e => e.wakeDate === date);
    const confirmed = nights.reduce((sum, e) => sum + e.totals.asleep, ZERO);
    return { date, asleepNs: nights.length && confirmed > ZERO ? confirmed : null, episodes: nights };
  });
  return { samples: accepted.map(s => ({ ...s.raw })), episodes, days, segments, totals: totalsFor(segments), issues, acceptedCount: accepted.length, excludedSources };
}

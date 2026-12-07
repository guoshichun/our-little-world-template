import { formatDuration, NS_PER_MINUTE, shiftDate } from "@/features/health/sleep-model";
import type { SleepDetail } from "@/types/database";

export const sleepCategories = { night: "夜间睡眠", nap: "小睡", unspecified: "未分类" } as const;
export const sleepSources = { manual: "手动填写", legacy_manual: "历史手动填写", legacy_model: "历史模型汇总" } as const;
export type SleepPeriod = "day" | "week" | "month";

export function sleepRange(period: SleepPeriod, date: string) {
  const anchor = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(anchor.getTime()) || anchor.toISOString().slice(0, 10) !== date) throw new Error("Invalid date");
  if (period === "day") return { start: date, end: date };
  if (period === "week") {
    const start = shiftDate(date, -((anchor.getUTCDay() + 6) % 7));
    return { start, end: shiftDate(start, 6) };
  }
  const start = `${date.slice(0, 7)}-01`;
  const end = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  return { start, end };
}

export function localSleepTime(ns: string, timezone: string) {
  const value = BigInt(ns);
  const unit = BigInt(1000000);
  const millis = value / unit - (value < BigInt(0) && value % unit !== BigInt(0) ? BigInt(1) : BigInt(0));
  const options: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" };
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone:timezone }); }
  catch { format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone:"UTC" }); }
  const segments = format.formatToParts(Number(millis));
  const parts = Object.fromEntries(segments.map(part => [part.type, part.value]));
  return { input: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`,
    label: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName}` };
}

export function sleepTrend(rows: SleepDetail[], start: string, end: string) {
  const days = [];
  const byDate = new Map<string, SleepDetail[]>();
  for (const row of rows) {
    const group = byDate.get(row.wake_date);
    if (group) group.push(row);
    else byDate.set(row.wake_date, [row]);
  }
  for (let day = start; day <= end;) {
    const daily = [...(byDate.get(day) ?? [])].sort((a, b) => {
      const left = BigInt(a.start_ns), right = BigInt(b.start_ns);
      return left < right ? -1 : left === right ? 0 : 1;
    });
    let previousEnd: bigint | null = null;
    let sum = BigInt(0);
    let issue = "";
    for (const row of daily) {
      if (row.asleep_ns === null) issue = "时长不完整";
      else sum += BigInt(row.asleep_ns);
      if (previousEnd !== null && BigInt(row.start_ns) < previousEnd) { issue = "区间有重叠"; break; }
      previousEnd = BigInt(row.end_ns);
    }
    const minutes = !daily.length || issue ? null : Number(sum / NS_PER_MINUTE);
    days.push({ day, minutes, label: issue || (daily.length ? formatDuration(sum) : "无记录") });
    if (day === end) break;
    day = shiftDate(day,1);
  }
  return days;
}

export function sleepAlerts(row: SleepDetail) {
  const notes = [];
  if (row.asleep_ns === null) notes.push("未提供睡眠总时长");
  else {
    const minutes = BigInt(row.asleep_ns) / NS_PER_MINUTE;
    if (row.category === "night" && (minutes < BigInt(180) || minutes > BigInt(720))) notes.push("总时长偏离录入检查范围，请核对记录");
  }
  if (row.quality_flags.length) notes.push(`原历史汇总含 ${row.quality_flags.length} 项数据质量标记`);
  return notes;
}

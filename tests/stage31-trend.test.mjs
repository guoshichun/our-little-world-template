import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const { sleepRange, localSleepTime, sleepTrend, sleepAlerts } = loadTs("src/features/sleep-integration/history.ts");
const day = "2026-03-08";
const minute = 60000000000n;
const row = (start, end, asleep, date = day) => ({
  wake_date:date,start_ns:String(BigInt(start)*minute),end_ns:String(BigInt(end)*minute),
  asleep_ns:asleep===null ? null : String(BigInt(asleep)*minute),category:"night",quality_flags:[],
});

test("sleep range uses Monday weeks, leap month and exact selected days", () => {
  assert.deepEqual({...sleepRange("day",day)},{start:day,end:day});
  assert.deepEqual({...sleepRange("week",day)},{start:"2026-03-02",end:day});
  assert.deepEqual({...sleepRange("month","2024-02-29")},{start:"2024-02-01",end:"2024-02-29"});
  assert.throws(() => sleepRange("day","2025-02-29"));
});

test("trend sums distinct intervals and keeps absent/overlap/incomplete/zero separate", () => {
  const trend = sleepTrend([row(0,420,390),row(420,450,20),row(0,40,null,"2026-03-09"),
    row(0,40,39,"2026-03-10"),row(30,80,20,"2026-03-10"),row(0,2,0,"2026-03-11")],day,"2026-03-12");
  assert.deepEqual(Array.from(trend,value => value.minutes),[410,null,null,0,null]);
  assert.deepEqual(Array.from(trend,value => value.label),["6 小时 50 分钟","时长不完整","区间有重叠","0 小时 0 分钟","无记录"]);
  assert.deepEqual([...sleepAlerts(row(0,420,null))],["未提供睡眠总时长"]);
  assert.match(sleepAlerts(row(0,50,35))[0],/请核对记录/);
});

test("equal local wall time retains different DST offsets for the two actual instants", () => {
  const instant = iso => String(BigInt(Date.parse(iso))*1000000n);
  const earlier = localSleepTime(instant("2026-11-01T05:30:00Z"),"America/New_York");
  const later = localSleepTime(instant("2026-11-01T06:30:00Z"),"America/New_York");
  assert.equal(earlier.input,later.input);
  assert.match(earlier.label,/GMT-04:00/);
  assert.match(later.label,/GMT-05:00/);
});

"use client";

import { useActionState, useState } from "react";
import type { HealthRecord, SleepDetail } from "@/types/database";
import { saveSleep } from "./actions";
import { localSleepTime, sleepCategories } from "./history";

export function SleepForm({ date, entry, parent }: { date: string; entry?: SleepDetail; parent?: HealthRecord }) {
  const [result, action, pending] = useActionState(saveSleep, { message: "", ok: false });
  const locked = entry && entry.source !== "manual";
  const [draft, setDraft] = useState({
    start: entry ? localSleepTime(entry.start_ns, entry.report_timezone).input : "",
    end: entry ? localSleepTime(entry.end_ns, entry.report_timezone).input : `${date}T07:00`,
    zone: entry?.report_timezone ?? "UTC",
    startFold: entry?.start_fold ?? "",
    endFold: entry?.end_fold ?? "",
    asleep: entry?.asleep_ns ? String(BigInt(entry.asleep_ns) / BigInt(60000000000)) : "",
    title: parent?.title ?? "睡眠记录",
    notes: parent?.notes ?? "",
    category: entry?.category ?? "night",
  });
  const set = (key: keyof typeof draft, value: string) => setDraft(previous => ({ ...previous, [key]: value }));
  return <form action={action} className="independent-form sleep-form">
    {entry && <><input name="id" type="hidden" value={entry.record_id}/><input name="version" type="hidden" value={entry.version}/></>}
    <label className="field">标题<input name="title" value={draft.title} onChange={event => set("title", event.target.value)} maxLength={120} required/></label>
    <label className="field">睡眠类别<select name="category" value={draft.category} onChange={event => set("category", event.target.value)}>
      {Object.entries(sleepCategories).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    {locked ? <p>历史原始时间和时长已保留，可编辑分类、标题和备注。</p> : <>
      <label className="field">时区（IANA）<input name="zone" value={draft.zone}
        onChange={event => set("zone", event.target.value)} placeholder="Asia/Shanghai" maxLength={64} required/></label>
      <button type="button" className="text-button" onClick={() => set("zone", Intl.DateTimeFormat().resolvedOptions().timeZone)}>使用此设备时区</button>
      <div className="sleep-fields">
        <label className="field">入睡时间<input name="start" type="datetime-local" value={draft.start} onChange={event => set("start", event.target.value)} required/></label>
        <label className="field">起床时间<input name="end" type="datetime-local" value={draft.end} onChange={event => set("end", event.target.value)} required/></label>
      </div>
      <details className="sleep-fold" open={result.message.includes("时区回拨") || undefined}>
        <summary>时钟回拨时的选项</summary>
        <div className="sleep-fields">
          {([["startFold","入睡时间重复时"],["endFold","起床时间重复时"]] as const).map(([key,label]) => (
            <label className="field" key={key}>{label}<select name={key} value={draft[key]} onChange={event => set(key,event.target.value)}>
              <option value="">未指定</option><option value="earlier">第一次</option><option value="later">第二次</option>
            </select></label>
          ))}
        </div>
      </details>
      <label className="field">手动填写的睡眠总时长（分钟）
        <input name="asleep" type="number" min={0} max={999999} inputMode="numeric" value={draft.asleep}
          placeholder="未知可留空" onChange={event => set("asleep", event.target.value)}/>
      </label>
    </>}
    <label className="field">备注<textarea name="notes" rows={3} maxLength={4000} value={draft.notes} onChange={event => set("notes", event.target.value)}/></label>
    <button type="submit" className="text-button" disabled={pending}>{pending ? "正在保存…" : entry ? "保存修改" : "保存手动睡眠"}</button>
    {result.message && <p role={result.ok ? "status" : "alert"}>{result.message}</p>}
  </form>;
}

import type { Metadata } from "next";
import { AttachmentPanel } from "@/features/attachments/panel";
import { loadAttachments } from "@/features/attachments/list";
import { formatDuration, NS_PER_MINUTE } from "@/features/health/sleep-model";
import { CommandForm } from "@/features/independent/command-form";
import { requireIndependentSession } from "@/features/independent/session";
import { IndependentShell } from "@/features/independent/shell";
import { SleepForm } from "@/features/sleep-integration/form";
import { localSleepTime, sleepAlerts, sleepCategories, sleepRange, sleepSources, sleepTrend, type SleepPeriod } from "@/features/sleep-integration/history";
import { demoMode } from "@/lib/server/demo-mode.mjs";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import "@/features/sleep-integration/panel.css";

export const metadata: Metadata = { title: "睡眠管理" };
const limit = 150;

export default async function SleepPage({ searchParams }: { searchParams: Promise<{ period?: string; date?: string; add?: string }> }) {
  const { client, user } = await requireIndependentSession();
  const query = await searchParams;
  const period: SleepPeriod = query.period === "day" || query.period === "month" ? query.period : "week";
  const latest = query.date || query.add === "1" ? null :
    await client.from("sleep_details").select("wake_date").order("wake_date", { ascending: false }).limit(1).maybeSingle();
  const fallback = latest?.data?.wake_date ?? new Date().toISOString().slice(0, 10);
  let date = typeof query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.date) ? query.date : fallback;
  let range;
  try {
    range = sleepRange(period,date);
    if (range.start.length !== 10 || range.end.length !== 10) throw new Error("Outside date range");
  } catch {
    date = new Date().toISOString().slice(0, 10);
    range = sleepRange(period,date);
  }
  const details = await client.from("sleep_details").select("*").gte("wake_date",range.start).lte("wake_date",range.end)
    .order("wake_date",{ ascending:false }).order("record_id").limit(limit+1);
  const rows = details.data ?? [];
  const ids = rows.slice(0,limit).map(row => row.record_id);
  const [[records, shares, pair], attachments] = await Promise.all([
    Promise.all([
      ids.length ? client.from("health_records").select("*").in("id",ids) : { data:[], error:null },
      ids.length ? client.from("record_share_grants").select("id,record_id").in("record_id",ids).is("revoked_at",null) : { data:[], error:null },
      client.from("pairings").select("id").is("ended_at",null).maybeSingle(),
    ]),
    demoMode(process.env) || attachmentTarget(process.env) ? loadAttachments(client,ids) : null,
  ]);
  const parents = new Map((records.data ?? []).map(row => [row.id,row]));
  const grants = new Map((shares.data ?? []).map(row => [row.record_id,row.id]));
  const trend = rows.length > limit ? [] : sleepTrend(rows.filter(row => row.owner_user_id === user.id && parents.has(row.record_id)),range.start,range.end);
  const maximum = Math.max(0,...trend.map(day => day.minutes ?? 0));
  const scale = Math.max(60,maximum);
  const knownDays = trend.flatMap(day => day.minutes === null ? [] : [day.minutes]);
  const average = knownDays.length ? Math.round(knownDays.reduce((sum, minutes) => sum + minutes, 0) / knownDays.length) : 0;
  return <IndependentShell page="/sleep" title="睡眠管理">
    <form method="get" className="sleep-filter">
      <label>查看范围<select name="period" defaultValue={period}><option value="day">日</option><option value="week">周</option><option value="month">月</option></select></label>
      <label>选择日期<input name="date" type="date" defaultValue={date} min="1900-01-01" max="9999-12-31" required/></label>
      <button type="submit" className="text-button">查看睡眠历史</button>
    </form>
    <details id="add-sleep" className="card health-setting-card" open={query.add === "1" || undefined}>
      <summary>添加手动睡眠</summary>
      <SleepForm date={date}/>
    </details>
    {details.error || records.error || shares.error || pair.error ? <p role="alert">暂时无法读取睡眠历史。</p> : <>
      <section className="card health-setting-card">
        <h2>我的睡眠趋势</h2>
        <p className="sleep-chart-caption">{range.start} 至 {range.end} · 按记录所在时区的起床日期统计</p>
        {rows.length > limit ? <p>所选范围含超过 {limit} 条记录，请缩短日期范围查看完整趋势。</p> :
          knownDays.length ? <figure className="sleep-trend">
            <dl className="sleep-stats">
              <div><dt>时长完整的天数</dt><dd>{knownDays.length} 天</dd></div>
              <div><dt>这些天的日均睡眠</dt><dd>{formatDuration(BigInt(average)*NS_PER_MINUTE)}</dd></div>
              <div><dt>单日最长</dt><dd>{formatDuration(BigInt(maximum)*NS_PER_MINUTE)}</dd></div>
            </dl>
            <figcaption className="sleep-chart-caption">每日记录时长</figcaption>
            <div className="sleep-chart-scroll">
              <ol className="sleep-chart" aria-label="每日睡眠时长">
                {trend.map(day => <li key={day.day} className="sleep-bar" title={`${day.day} · ${day.label}`}>
                  <span className="sleep-bar-rail" aria-hidden="true">{day.minutes !== null &&
                    <span className="sleep-bar-value" style={{ height:`${100*day.minutes/scale}%` }}/>}</span>
                  <span aria-label={`${day.day} ${day.label}`}>{day.day.slice(-2)}</span>
                </li>)}
              </ol>
            </div>
            <details><summary>查看每日数值</summary><ul className="sleep-daily-list">
              {trend.map(day => <li key={day.day}>{day.day} · {day.label}</li>)}
            </ul></details>
          </figure> : <p>这段日期没有可汇总的本人睡眠时长。</p>}
      </section>
      {parents.size === 0 && <p>所选日期没有详细睡眠记录。</p>}
      {rows.slice(0,limit).map(row => {
        const parent = parents.get(row.record_id);
        if (!parent) return null;
        const own = row.owner_user_id === user.id;
        const grant = grants.get(row.record_id);
        const alerts = sleepAlerts(row);
        const stageTimes = ([["REM",row.rem_ns],["深睡",row.deep_ns],["核心睡眠",row.core_ns]] as const)
          .filter((item): item is readonly [typeof item[0],string] => item[1] !== null);
        return <article className="card health-setting-card sleep-card" key={row.record_id}>
          <h2>{parent.title}</h2>
          <p>{sleepCategories[row.category]} · {sleepSources[row.source]} · {own ? (grant ? "已授权给配对方" : "仅本人") : "配对方授权 · 只读"}</p>
          <dl className="sleep-times">
            <div><dt>入睡</dt><dd>{localSleepTime(row.start_ns,row.report_timezone).label}</dd></div>
            <div><dt>起床</dt><dd>{localSleepTime(row.end_ns,row.report_timezone).label}</dd></div>
            <div><dt>时区</dt><dd>{row.report_timezone}</dd></div>
            <div><dt>睡眠总时长</dt><dd>{row.asleep_ns === null ? "未知" : formatDuration(BigInt(row.asleep_ns))}</dd></div>
            {stageTimes.map(([name,value]) => <div key={name}><dt>{name}</dt><dd>{formatDuration(BigInt(value))}{name === "REM" && row.rem_status === "partial" ? "（不完整）" : ""}</dd></div>)}
          </dl>
          {parent.notes && <p>{parent.notes}</p>}
          {alerts.length > 0 && <ul>{alerts.map(alert => <li key={alert}>{alert}</li>)}</ul>}
          {attachments && (attachments.error ? <p role="alert">暂时无法读取附件。</p> :
            <AttachmentPanel files={attachments.data.filter(file => file.record_id === row.record_id)} user={user.id} record={row.record_id}
              sharing={own ? (grant ? "shared" : "private") : "received"}/>)}
          {own && <>
            <details><summary>编辑睡眠记录</summary><SleepForm key={row.version} date={date} entry={row} parent={parent}/></details>
            {grant ? <CommandForm command="revoke" id={grant} submit="撤销这条授权"/> :
              pair.data && <CommandForm command="share" id={row.record_id} submit="只分享这条记录"/>}
            <details><summary>删除睡眠记录</summary><CommandForm command="delete" id={row.record_id} submit="确认删除睡眠记录"/></details>
          </>}
        </article>;
      })}
    </>}
  </IndependentShell>;
}

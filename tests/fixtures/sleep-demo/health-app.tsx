"use client";

import { useId, useMemo, useReducer, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { formatClock, formatDuration, getRemSummary, minutesForDisplay, type SleepEpisode, type TimelineStage } from "@/features/health/sleep-model";
import { demoProfileDataset, demoProfileDatasets, DEMO_ENDING_ON, type DemoScenario } from "./demo-data";
import { analyzeProfileSleep, createHealthDemoState, healthDemoReducer, requireProfile, type HealthDemoState, type ProfileView } from "./profile-model";
import { HealthShell } from "@/features/health/health-shell";

const LABELS: Record<TimelineStage, string> = { core: "核心", deep: "深睡", rem: "REM", awake: "清醒", unknown: "未知阶段", conflict: "分期冲突", unrecorded: "未记录" };
const ZERO = BigInt(0);
const hasSleepData = (value: bigint | null): value is bigint => value !== null && value > ZERO;
const readableDate = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`;

function StageChart({ episode, timezone }: { episode: SleepEpisode; timezone: string }) {
  const span = episode.endNs - episode.startNs;
  const rem = getRemSummary(episode);
  return <>
    <div className="health-stage-track" role="img" aria-label={`模拟睡眠阶段时间线，${formatClock(episode.startNs, timezone)} 至 ${formatClock(episode.endNs, timezone)}。详细时长见下方文字。`}>
      {episode.segments.map((s, i) => <span key={i} className={`health-stage health-stage-${s.stage}`} style={{ width: `${Number(s.endNs - s.startNs) / Number(span) * 100}%` }}/>) }
    </div>
    <div className="health-axis"><span>{formatClock(episode.startNs, timezone)}</span><span>记录跨午夜连续统计</span><span>{formatClock(episode.endNs, timezone)}</span></div>
    <dl className="health-stage-grid">
      {(["deep", "core", "rem", "awake"] as const).map(stage => <div key={stage}>
        <dt><i className={`health-dot health-stage-${stage}`}/>{LABELS[stage]}</dt>
        <dd>{stage === "rem" ? <>
          {rem.durationNs === null ? "—" : formatDuration(rem.durationNs)}
          {rem.status !== "complete" && <><br/><small className="health-muted">{rem.status === "partial" ? "数据不完整 · 仅已确认时长" : "数据缺失"}</small></>}
        </> : formatDuration(episode.totals[stage])}</dd>
      </div>)}
    </dl>
    {(episode.totals.unknown > ZERO || episode.totals.conflict > ZERO || episode.totals.unrecorded > ZERO) && <p className="health-quality" role="status">未计入睡眠：未知 {formatDuration(episode.totals.unknown)} · 冲突 {formatDuration(episode.totals.conflict)} · 未记录 {formatDuration(episode.totals.unrecorded)}。不将这些区间推算为任何已知分期。</p>}
  </>;
}

function Overview({ initialState }: { initialState?: HealthDemoState }) {
  const [state, dispatch] = useReducer(healthDemoReducer, initialState, value => value ?? createHealthDemoState(demoProfileDatasets(), DEMO_ENDING_ON));
  const profileId = state.selected_profile_id;
  const dataset = requireProfile(state.datasets, profileId), profile = dataset.profile;
  const { scenario, timezone, chosen, tableOpen } = state.views[profileId];
  const updateView = (patch: Partial<ProfileView>) => dispatch({ type: "view", profile_id: profileId, patch });
  const scenarioId = useId(), zoneId = useId();
  const analysis = useMemo(() => analyzeProfileSleep(dataset.samples[scenario], profileId, { timezone, endingOn: DEMO_ENDING_ON }), [dataset, profileId, scenario, timezone]);
  const day = analysis.days.find(d => d.date === chosen) ?? analysis.days.at(-1)!;
  const episode = [...day.episodes].sort((a, b) => Number(b.totals.asleep - a.totals.asleep))[0];
  const incomplete = !!episode && (episode.totals.conflict > ZERO || episode.totals.unknown > ZERO || episode.totals.unrecorded > ZERO);
  return <>
    <div className="health-heading"><div><span className="eyebrow">HEALTH · A LITTLE CARE</span><h1 className="serif">把关心，留给每一个清晨。</h1><p>睡眠总览 · 所有图表均为虚构模拟数据</p></div><span className="health-date">演示周 · 2025.02.17 — 02.23</span></div>
    <section className="health-demo-note" aria-label="模拟数据说明"><Icon name="sparkle"/><div><strong>离线演示 · 非真实健康记录</strong><p>没有连接苹果健康或 Supabase，没有上传或启用真实分享。设备来源尚未逐样本确认。</p><p>共同账号可查看和管理两个档案。切换仅区分数据，不提供个人隐私隔离。</p></div></section>
    <section className="health-profile-panel" aria-label="健康档案切换">
      <div><span className="eyebrow">TWO PROFILES · ONE SHARED SPACE</span><h2 aria-live="polite">当前档案：{profile.name}</h2><p>每份记录都有自己的归属，关心也清清楚楚。</p></div>
      <div className="health-profile-switcher" role="group" aria-label="选择健康档案">{state.datasets.map(d => <button key={d.profile.profile_id} type="button" aria-pressed={profileId === d.profile.profile_id} onClick={() => dispatch({ type: "switch", profile_id: d.profile.profile_id })}>{d.profile.name}</button>)}</div>
    </section>
    <div className="health-controls"><div><label htmlFor={scenarioId}>模拟场景</label><select id={scenarioId} value={scenario} onChange={e => updateView({ scenario: e.target.value as DemoScenario })}><option value="complete">完整样本</option><option value="missing">阶段缺失</option><option value="conflict">重叠冲突</option><option value="empty">没有数据</option></select></div><div><label htmlFor={zoneId}>查看时区（仅演示）</label><select id={zoneId} value={timezone} onChange={e => updateView({ timezone: e.target.value })}><option value="Asia/Shanghai">Asia/Shanghai</option><option value="America/New_York">America/New_York</option><option value="Europe/London">Europe/London</option></select></div></div>
    <div className="health-overview-grid" data-profile-id={profileId}>
      <section className="card health-summary" aria-labelledby="health-sleep-title">
        <div className="health-card-head"><h2 id="health-sleep-title">{profile.name} · {readableDate(day.date)} · {incomplete ? "可确认睡眠" : "睡眠总时长"}</h2><span className="health-tag">模拟</span></div>
        {episode ? <>
          <p className="health-big-number">{episode.totals.asleep > ZERO ? formatDuration(episode.totals.asleep) : "暂无法确认"}</p>
          <p className="health-summary-caption">{formatClock(episode.startNs, timezone)} — {formatClock(episode.endNs, timezone)}<span>按记录结束日归档 · {day.episodes.length > 1 ? `当日共 ${day.episodes.length} 次记录，展示最长一次` : "一次连续睡眠记录"}</span></p>
          <StageChart episode={episode} timezone={timezone}/>
          <p className="health-footnote">总睡眠只计核心、深睡和 REM 的有效区间；在床不与睡眠相加。各项显示取整，总计按原始精度汇总，可能相差 1 分钟。REM 完整性仅针对本次记录范围，不代表设备导出完整。</p>
        </> : <div className="health-empty"><Icon name="clock"/><h3>这一天还没有睡眠样本</h3><p>缺失记录不会显示为 0 小时。可以切换模拟场景或选择另一天。</p></div>}
      </section>
      <aside className="health-side-cards">
        <section className="card health-source" data-profile-id={profileId}><span className="eyebrow">DATA SOURCE · {profile.name}</span><h2>数据从哪里来</h2><div className="health-source-icon"><Icon name="clock"/></div>{dataset.sources.length ? dataset.sources.map(source => <div key={source.source_id} data-profile-id={source.profile_id}><strong>{source.label} · 来源未确认</strong><p>{source.description}</p></div>) : <p>当前档案的模拟来源记录已清空。</p>}<ul className="health-device-list" aria-label={`${profile.name}的模拟设备`}>{dataset.devices.map(device => <li key={device.device_id} data-profile-id={device.profile_id}><strong>{device.name}</strong><span>{device.description}</span></li>)}</ul><span className="health-inline-status">来源状态：{dataset.sources.length ? "未确认 · 不是 Apple Watch 实测" : "暂无模拟记录"}</span></section>
        <section className="card health-sync" data-profile-id={profileId}><div className="health-card-head"><h2>{profile.name} · 同步与分享</h2><Icon name="letter"/></div><dl><div><dt>真实同步</dt><dd>从未连接</dd></div><div><dt>真实分享</dt><dd>未启用</dd></div><div><dt>模拟数据更新时间</dt><dd>{dataset.updated_at ? <time dateTime={dataset.updated_at}>{new Intl.DateTimeFormat("zh-CN", { timeZone: timezone, dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(dataset.updated_at))} · {timezone}</time> : "暂无模拟记录"}</dd></div></dl><Link prefetch={false} className="text-link" href="/profile">查看分享与同步设置 →</Link></section>
      </aside>
      <section className="card health-trend" aria-labelledby="health-trend-title" data-profile-id={profileId}>
        <div className="health-card-head"><div><span className="eyebrow">THE PAST SEVEN DAYS</span><h2 id="health-trend-title">最近 7 天，慢慢看。</h2></div><span className="health-muted">虚构演示周</span></div>
        <p className="health-trend-description">仅统计{profile.name}，按所选时区的记录结束日汇总，多次睡眠合计；点击日期查看记录。</p>
        <div className="health-bars" aria-label="最近七天模拟睡眠趋势">
          {analysis.days.map(d => {
            const n = hasSleepData(d.asleepNs) ? minutesForDisplay(d.asleepNs) : null;
            return <button key={d.date} type="button" data-profile-id={d.profile_id} aria-pressed={day.date === d.date} aria-label={`${profile.name}，${d.date}，${n === null ? "没有有效睡眠记录" : formatDuration(d.asleepNs!)}，选择日期`} onClick={() => updateView({ chosen: d.date })} className={day.date === d.date ? "health-bar-button health-bar-selected" : "health-bar-button"}>
              <span className="health-bar-value">{n === null ? "—" : `${(n / 60).toFixed(1)}h`}</span>
              <span className="health-bar-well" aria-hidden="true">
                {n !== null && <span className="health-bar" style={{ height: `${Math.min(100, n / 600 * 100)}%` }}/>}
              </span>
              <span className="health-bar-date">{d.date.slice(5).replace("-", "/")}</span>
            </button>;
          })}
        </div>
        <details key={profileId} className="health-data-table" open={tableOpen} onToggle={e => { if (e.currentTarget.open !== tableOpen) updateView({ tableOpen: e.currentTarget.open }); }} data-profile-id={profileId}><summary>查看精确到分钟的文字表格</summary><table><caption>{profile.name} · 模拟睡眠时长，汇总后才四舍五入；— 表示没有有效睡眠记录</caption><thead><tr><th scope="col">日期</th><th scope="col">可确认睡眠</th><th scope="col">记录次数</th></tr></thead><tbody>{analysis.days.map(d => <tr key={d.date} data-profile-id={d.profile_id}><th scope="row">{d.date}</th><td>{hasSleepData(d.asleepNs) ? formatDuration(d.asleepNs) : <span aria-label="没有有效睡眠记录">—</span>}</td><td>{d.episodes.length}</td></tr>)}</tbody></table></details>
      </section>
    </div>
    <section className="health-demo-actions" aria-label="当前档案模拟数据管理"><div><strong>{profile.name} · 本页模拟记录</strong><p>清空与恢复只影响当前档案的内存数据，刷新页面会恢复全部虚构样本。</p></div>{state.pending_clear_profile_id === profileId ? <div className="health-clear-confirm" role="group" aria-label={`确认清空${profile.name}`}><p>仅清空{profile.name}的全部模拟场景、来源和设备，另一档案不受影响。</p><Button type="button" variant="outline" onClick={() => dispatch({ type: "confirm_clear", profile_id: profileId })}>确认清空{profile.name}</Button><Button type="button" variant="ghost" onClick={() => dispatch({ type: "cancel_clear" })}>取消</Button></div> : <div className="health-demo-action-buttons"><Button type="button" variant="outline" onClick={() => dispatch({ type: "request_clear", profile_id: profileId })}>清空{profile.name}的模拟记录</Button><Button type="button" variant="ghost" onClick={() => dispatch({ type: "restore", profile_id: profileId, dataset: demoProfileDataset(profileId) })}>恢复{profile.name}模拟数据</Button></div>}</section>
    <p className="health-method">统计说明：重复样本去重，相同分期的重叠区间仅计一次；冲突区间保留提示。默认间隔 90 分钟归组，仅为本地演示规则，不代表设备原始分组。</p>
  </>;
}

function Settings() {
  const [sharing, setSharing] = useState(false), [acknowledged, setAcknowledged] = useState(false);
  const shareId = useId(), acknowledgeId = useId();
  return <>
    <div className="health-heading"><div><span className="eyebrow">SHARING & SYNC</span><h1 className="serif">关心，也尊重边界。</h1><p>分享与同步设置 · 离线交互演示</p></div></div>
    <section className="health-demo-note"><Icon name="sparkle"/><div><strong>此页不会保存或发送任何设置</strong><p>开关只演示交互，离开或刷新页面后重置。真实健康分享仍未启用。</p></div></section>
    <div className="health-settings-grid">
      <section className="card health-setting-card"><span className="eyebrow">A SHARED VIEW</span><h2 className="serif">外部摘要分享演示</h2><p>共同账号默认可查看和管理两个档案。此开关只演示外部摘要分享，不限制双方的共同访问，也不提供个人隐私隔离。</p><div className="health-toggle-row"><label htmlFor={shareId}>演示：{sharing ? "已开启" : "已暂停"}<small>不会改变真实分享状态</small></label><input id={shareId} type="checkbox" role="switch" checked={sharing} onChange={e => setSharing(e.target.checked)}/></div><p className="health-setting-feedback" role="status">{sharing ? "演示已开启；真实分享仍未启用，未发送网络请求。" : "演示已暂停；真实分享仍未启用。"}</p></section>
      <section className="card health-setting-card"><span className="eyebrow">CONNECTION STATUS</span><h2 className="serif">先确认，再连接。</h2><dl className="health-setting-list"><div><dt>iPhone 样本字段</dt><dd>时间、阶段、持续时间已本地验证</dd></div><div><dt>逐条设备来源</dt><dd>尚未确认</dd></div><div><dt>上传凭证</dt><dd>未创建</dd></div><div><dt>服务器与数据库</dt><dd>未接入</dd></div><div><dt>最后真实同步时间</dt><dd>暂无</dd></div></dl></section>
      <section className="card health-setting-card health-settings-full"><h2>这一次，先把数据算清楚。</h2><ul className="health-rules"><li>原始开始、结束时间保持不变；内部精确计算，显示时才舍入。</li><li>未知分期、清醒和在床时长不计入总睡眠；相互冲突的分期也不猜测。</li><li>查看时区影响日期归属，不改变真实经过的时间。</li><li>未来接入时使用独立、可撤销的上传凭证；本轮不创建凭证或数据库表。</li></ul><div className="health-ack"><input id={acknowledgeId} type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)}/><label htmlFor={acknowledgeId}>我理解当前页面仅使用虚构数据，不会启用真实分享。</label></div><p className="health-setting-feedback" role="status">{acknowledged ? "已确认演示边界（仅本页状态）。" : "可勾选确认，体验本地设置交互。"}</p><Button asChild variant="outline"><Link prefetch={false} href="/">返回睡眠总览</Link></Button></section>
    </div>
  </>;
}

export function HealthApp({ view, initialDemoState }: { view: "overview" | "settings"; initialDemoState?: HealthDemoState }) {
  return <HealthShell view={view} footer="离线原型 / 全部为虚构模拟数据">
    {view === "overview" ? <Overview initialState={initialDemoState}/> : <Settings/>}
  </HealthShell>;
}

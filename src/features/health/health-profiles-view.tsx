"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ReloadButton } from "@/components/ui/reload-button";
import { healthHref, HealthLoading, HealthShell, type HealthProfileParameter, type HealthView } from "./health-shell";
import type { HealthProfile, HealthProfilesResult, HealthSleepResult } from "./profile-service";
import { ManualSleepForm } from "./manual-sleep-form";

const readErrors = {
  unauthorized: { title: "无权查看健康档案", detail: "请确认自己的账号已获健康访问授权。" },
  unavailable: { title: "健康档案暂时无法读取", detail: "请稍后刷新页面重试。" },
  "not-configured": { title: "健康档案服务尚未配置", detail: "配置本地档案服务后可重试。" },
};

const sleepErrors = {
  unauthorized: "无权查看该档案的睡眠记录。",
  unavailable: "暂时无法读取睡眠记录，请稍后重试。",
  "not-configured": "睡眠读取接口尚未启用。",
};

function SleepRecords({ result }: { result: HealthSleepResult }) {
  const [range, setRange] = useState({ from: "", to: "" });
  const hasFilter = Boolean(range.from || range.to);
  const invalidRange = Boolean(range.from && range.to && range.from > range.to);
  const records = result.status === "ready" ? result.records : [];
  const visibleRecords = invalidRange ? [] : records.filter(record =>
    (!range.from || record.wakeDate >= range.from) && (!range.to || record.wakeDate <= range.to));

  return <section className="card health-setting-card health-sleep-records" aria-labelledby="health-sleep-records">
    <h2 id="health-sleep-records">睡眠记录</h2>
    {records.length > 0 && <fieldset className="health-sleep-filter">
      <legend>按结束日期筛选</legend>
      <div>
        <label htmlFor="health-sleep-from">开始日期</label>
        <input id="health-sleep-from" type="date" value={range.from} onChange={event => setRange({ ...range, from: event.target.value })}/>
      </div>
      <div>
        <label htmlFor="health-sleep-to">结束日期</label>
        <input id="health-sleep-to" type="date" value={range.to} onChange={event => setRange({ ...range, to: event.target.value })}/>
      </div>
      {hasFilter && <button type="button" className="text-button" onClick={() => setRange({ from: "", to: "" })}>清除筛选</button>}
    </fieldset>}
    {result.status !== "ready" ? <p role="alert">{sleepErrors[result.status]}</p>
      : records.length === 0 ? <p>暂无睡眠记录。</p>
      : invalidRange ? <p role="alert">开始日期不能晚于结束日期。</p>
      : visibleRecords.length === 0 ? <p role="status">所选日期内暂无睡眠记录。</p>
      : <div className="health-data-table health-record-table">
        <table>
          <caption>{hasFilter ? `最近 30 条睡眠记录中有 ${visibleRecords.length} 条符合筛选` : "最近 30 条睡眠记录"}</caption>
          <thead><tr>
            <th scope="col">结束日期与时间段</th>
            <th scope="col">可确认睡眠</th>
            <th scope="col" aria-label="快速眼动睡眠（REM）">REM 睡眠</th>
          </tr></thead>
          <tbody>{visibleRecords.map(record => <tr key={record.id}>
            <th scope="row"><time dateTime={record.wakeDate}>{record.wakeDate}</time><br/>{record.timeRange}</th>
            <td>{record.asleep}</td>
            <td>{record.rem}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}

function slotLabel(profile: HealthProfile) {
  return profile.slot === "partner_a" ? "档案 A" : "档案 B";
}

export function HealthProfilesView({ view, result, requestedId, manualSleep = false, accountAction }: {
  view: HealthView;
  result: HealthProfilesResult;
  requestedId: HealthProfileParameter;
  manualSleep?: boolean;
  accountAction?: ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingProfile, setPendingProfile] = useState<HealthProfileParameter>();
  const profileId = isPending ? pendingProfile : requestedId;
  const profiles = result.status === "ready" ? result.profiles : [];
  const selected = profiles.find(profile => profile.profile_id === profileId);
  const sleep = result.status === "ready" ? result.sleep : undefined;
  const error = result.status === "ready" ? null : readErrors[result.status];

  function navigate(destination: HealthView, profile: HealthProfileParameter) {
    const href = healthHref(destination, profile);
    if (!isPending && href === healthHref(view, requestedId)) return;
    setPendingProfile(profile);
    startTransition(() => router.push(href));
  }

  function selectProfile(event: FormEvent<HTMLFormElement>) {
    const button = (event.nativeEvent as SubmitEvent).submitter;
    if (!(button instanceof HTMLButtonElement) || button.name !== "profile") return;
    event.preventDefault();
    navigate(view, button.value);
  }

  return <HealthShell view={view} profile={profileId} onNavigate={destination => navigate(destination, profileId)} accountAction={accountAction} footer={manualSleep ? "健康档案" : "健康档案 · 只读"}>
    <div className="health-heading">
      <div>
        <h1 className="serif">{view === "overview" ? "健康总览" : "我的档案"}</h1>
        <p>当前账号可查看有权限的档案。</p>
      </div>
    </div>
    {isPending && <HealthLoading/>}
    {error ? !isPending && <section className="health-profile-panel" role="alert">
      <div><h2>{error.title}</h2><p>{error.detail}</p>{result.status === "unavailable" && <ReloadButton/>}</div>
    </section> : profiles.length === 0 && profileId === undefined ? !isPending && <section className="health-profile-panel">
      <div><h2>暂无健康档案</h2><p>当前账号没有可查看的档案。</p></div>
    </section> : <>
      <section className="health-profile-panel" aria-label="健康档案">
        {!isPending && <div>
          <h2>{selected ? selected.display_name || slotLabel(selected)
            : profileId === undefined ? "选择健康档案" : "该档案不可用"}</h2>
          <p>{selected ? `${slotLabel(selected)} · 报告时区 ${selected.report_timezone}`
            : profileId === undefined ? "请选择要查看的档案。" : "无权查看该档案。"}</p>
        </div>}
        {profiles.length > 0 && <form action={healthHref(view)} method="get" onSubmit={selectProfile}
          className="health-profile-switcher" aria-label="选择健康档案">
          {profiles.map(profile => <button key={profile.profile_id} type="submit" name="profile"
            value={profile.profile_id} aria-pressed={profile.profile_id === selected?.profile_id}>
            {slotLabel(profile)}
          </button>)}
        </form>}
      </section>
      {!isPending && view === "overview" && sleep && sleep.profileId === selected?.profile_id
        && <SleepRecords key={sleep.profileId} result={sleep.result}/>}
      {!isPending && view === "overview" && selected && manualSleep
        && <ManualSleepForm key={"manual:" + selected.profile_id} profileId={selected.profile_id}/>}
      {!isPending && view === "settings" && selected && <section className="card health-setting-card">
        <h2>分享与同步状态</h2>
        <p>当前仅提供档案读取，分享和同步尚未开放。</p>
      </section>}
    </>}
  </HealthShell>;
}

import Link from "next/link";
import { formatDuration } from "@/features/health/sleep-model";
import { sleepSources } from "@/features/sleep-integration/history";
import { demoMode } from "@/lib/server/demo-mode.mjs";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import { recordKinds } from "./record-kinds";
import { requireIndependentSession } from "./session";
import { IndependentShell } from "./shell";

export async function IndependentHome() {
  const { client, user } = await requireIndependentSession();
  const attachmentsEnabled = demoMode(process.env) || !!attachmentTarget(process.env);
  const [profile, pair, invitation, sleep, latest, attachments] = await Promise.all([
    client.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle(),
    client.from("pairings").select("id").is("ended_at", null).maybeSingle(),
    client.from("pairing_invitations").select("id").eq("status", "pending").gt("expires_at", new Date().toISOString()).maybeSingle(),
    client.from("sleep_details").select("wake_date,asleep_ns,source").eq("owner_user_id", user.id)
      .order("wake_date", { ascending: false }).order("end_ns", { ascending: false }).limit(1).maybeSingle(),
    client.from("health_records").select("id,owner_user_id,kind,title,recorded_on")
      .order("recorded_on", { ascending: false }).order("created_at", { ascending: false }).order("id").limit(6),
    attachmentsEnabled ? client.from("health_attachments").select("id", { count: "exact", head: true }).eq("status", "ready") : null,
  ]);
  const pairStatus = pair.error || invitation.error ? "状态暂不可用" :
    pair.data ? "已配对" : invitation.data ? "等待对方接受" : "未配对";

  return <IndependentShell page="/" title="健康总览">
    <section className="home-feature card" aria-labelledby="home-sleep">
      <div>
        <h2 id="home-sleep">我的睡眠</h2>
        <Link href="/sleep?add=1#add-sleep" prefetch={false} className="home-action">记录睡眠</Link>
        <Link href="/sleep" prefetch={false} className="home-history">睡眠历史与趋势</Link>
      </div>
      <div className="home-sleep-value">
        {sleep.error ? <p role="alert">最近睡眠暂时无法读取。</p> : sleep.data ? <>
          <p>最近一次记录 · <time dateTime={sleep.data.wake_date}>{sleep.data.wake_date}</time></p>
          <strong>{sleep.data.asleep_ns === null ? "时长未知" : formatDuration(BigInt(sleep.data.asleep_ns))}</strong>
          <p>{sleepSources[sleep.data.source]}</p>
        </> : <p>尚未记录睡眠。</p>}
      </div>
    </section>
    <div className="home-links">
      <Link href="/profile" prefetch={false} className="card home-link">
        <h2>个人档案</h2><p>{profile.error ? "档案暂不可用" : profile.data?.display_name || "我的档案"}</p>
      </Link>
      <Link href="/pairing" prefetch={false} className="card home-link">
        <h2>双人配对</h2><p>{pairStatus}</p>
      </Link>
      {attachments && <Link href="/profile#attachments" prefetch={false} className="card home-link">
        <h2>私人附件</h2><p>{attachments.error || attachments.count === null ? "数量暂不可用" : `${attachments.count} 个可访问文件`}</p>
      </Link>}
    </div>
    <section className="card health-setting-card home-recent" aria-labelledby="home-recent">
      <header><h2 id="home-recent">最近健康记录</h2><Link href="/records" prefetch={false}>查看全部</Link></header>
      {latest.error ? <p role="alert">最近记录暂时无法读取。</p> :
        latest.data?.length ? <ul>
          {latest.data.map(record => <li key={record.id}>
            <Link href={`/records?record=${record.id}`} prefetch={false}>
              <strong>{record.title}</strong>
              <span><time dateTime={record.recorded_on}>{record.recorded_on}</time> · {recordKinds[record.kind as keyof typeof recordKinds]}
                {record.owner_user_id !== user.id && " · 配对方授权"}</span>
            </Link>
          </li>)}
        </ul> : <p>还没有健康记录。</p>}
    </section>
  </IndependentShell>;
}

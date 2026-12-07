import type { Metadata } from "next";
import Link from "next/link";
import { CommandForm } from "@/features/independent/command-form";
import { requireIndependentSession } from "@/features/independent/session";
import { IndependentShell } from "@/features/independent/shell";
import { recordKinds } from "@/features/independent/record-kinds";
import type { HealthRecord } from "@/types/database";
import { AttachmentPanel } from "@/features/attachments/panel";
import { loadAttachments } from "@/features/attachments/list";
import { demoMode } from "@/lib/server/demo-mode.mjs";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import { uuid } from "@/features/attachments/limits";

export const metadata: Metadata = { title: "健康记录" };

function RecordForm({ record }: { record?: HealthRecord }) {
  return <CommandForm command="save" id={record?.id} submit={record ? "保存修改" : "保存私有记录"}>
    <label className="field">类别<select name="kind" defaultValue={record?.kind ?? "note"}>
      {Object.entries(recordKinds).filter(([kind]) => kind !== "sleep" || record?.kind === "sleep")
        .map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
    </select></label>
    <label className="field">日期<input name="date" type="date" required defaultValue={record?.recorded_on}/></label>
    <label className="field">标题<input name="title" required maxLength={120} defaultValue={record?.title}/></label>
    <label className="field">备注<textarea name="notes" rows={3} maxLength={4000} defaultValue={record?.notes}/></label>
  </CommandForm>;
}

export default async function RecordsPage({ searchParams }: { searchParams: Promise<{ kind?: string; record?: string }> }) {
  const query = await searchParams;
  const sleepOnly = query.kind === "sleep";
  const selected = typeof query.record === "string" && uuid.test(query.record) ? query.record : null;
  const { client, user } = await requireIndependentSession();
  const read = client.from("health_records").select("*").order("recorded_on", { ascending: false })
    .order("id", { ascending: false }).limit(100);
  if (sleepOnly) read.eq("kind", "sleep");
  if (selected) read.eq("id", selected);
  const [records, shares, pair] = await Promise.all([
    read,
    client.from("record_share_grants").select("id,record_id").is("revoked_at", null),
    client.from("pairings").select("id").is("ended_at", null).maybeSingle(),
  ]);
  const grants = new Map((shares.data ?? []).map(share => [share.record_id, share.id]));
  const sleepIds = (records.data ?? []).filter(record => record.kind === "sleep").map(record => record.id);
  const structured = sleepIds.length ? await client.from("sleep_details").select("record_id").in("record_id",sleepIds) : null;
  const sleepRecords = new Set(structured?.data?.map(record => record.record_id));
  const attachments = demoMode(process.env) || attachmentTarget(process.env)
    ? await loadAttachments(client, records.data?.map(record => record.id) ?? []) : null;
  return <IndependentShell page="/records" title={selected ? "记录详情" : sleepOnly ? "文字睡眠记录" : "健康记录"}>
    <Link prefetch={false} href={selected || sleepOnly ? "/records" : "/sleep"}>{selected || sleepOnly ? "返回全部记录" : "查看睡眠管理"}</Link>
    {!selected && !sleepOnly && <details className="card health-setting-card">
      <summary>添加健康记录</summary>
      <RecordForm/>
    </details>}
    {(records.error || shares.error || pair.error) ? <p role="alert">暂时无法读取健康记录。</p> :
      records.data.length === 0 ? <p>{selected ? "这条记录不可访问。" : "暂无可查看的记录。"}</p> : <>
        {records.data.length === 100 && <p>显示最近 100 条可查看的记录。</p>}
        {records.data.map(record => {
          const own = record.owner_user_id === user.id;
          const grant = grants.get(record.id);
          const kind = recordKinds[record.kind as keyof typeof recordKinds];
          return <article key={record.id} className="card health-setting-card independent-entry">
            <h2>{record.title}</h2>
            <div><time dateTime={record.recorded_on}>{record.recorded_on}</time> · {kind} · {own ? (grant ? "已授权给配对方" : "仅本人") : "配对方授权 · 只读"}</div>
            {record.notes && <p>{record.notes}</p>}
            {attachments && (attachments.error ? <p role="alert">暂时无法读取附件。</p> :
              <AttachmentPanel files={attachments.data.filter(file => file.record_id === record.id)}
                record={record.id} user={user.id} sharing={own ? (grant ? "shared" : "private") : "received"}/>)}
            {own && <>
              {sleepRecords.has(record.id) ? <Link prefetch={false} href={`/sleep?period=day&date=${record.recorded_on}`}>编辑详细睡眠记录</Link> : <details>
                <summary>编辑记录</summary>
                <RecordForm record={record}/>
              </details>}
              {grant ? <CommandForm command="revoke" id={grant} submit="撤销这条授权"/> :
                pair.data && <CommandForm command="share" id={record.id} submit="只分享这条记录"/>}
              <details>
                <summary>删除记录</summary>
                <CommandForm command="delete" id={record.id} submit="确认删除"/>
              </details>
            </>}
          </article>;
        })}
      </>}
  </IndependentShell>;
}

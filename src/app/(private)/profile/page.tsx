import type { Metadata } from "next";
import Link from "next/link";
import { HealthRoute, type HealthSearchParams } from "@/features/health/health-route";
import { IndependentShell } from "@/features/independent/shell";
import { CommandForm } from "@/features/independent/command-form";
import { requireIndependentSession } from "@/features/independent/session";
import { independentAccounts } from "@/lib/server/auth-session";
import { demoMode } from "@/lib/server/demo-mode.mjs";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import { AttachmentPanel } from "@/features/attachments/panel";
import { loadAttachments } from "@/features/attachments/list";

export const metadata: Metadata = { title: "我的档案" };
export default function HealthSettingsPage({ searchParams }: { searchParams: HealthSearchParams }) {
  if (independentAccounts()) return <IndependentProfile/>;
  return <HealthRoute view="settings" searchParams={searchParams}/>;
}

async function IndependentProfile() {
  const { client, user } = await requireIndependentSession();
  const { data, error } = await client.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle();
  const attachments = demoMode(process.env) || attachmentTarget(process.env) ? await loadAttachments(client) : null;
  return <IndependentShell page="/profile" title="我的档案">
    {error || !data ? <p role="alert">档案暂时无法读取。</p> :
      <section className="card health-setting-card">
        <h2>{data.display_name}</h2>
        <p>只有你的账号可以查看和编辑这份档案。</p>
        <CommandForm command="profile" submit="更新档案">
          <label className="field">档案名称<input name="displayName" required maxLength={80} defaultValue={data.display_name}/></label>
        </CommandForm>
      </section>}
    {attachments && <section id="attachments" className="card health-setting-card">
      {attachments.error ? <p role="alert">暂时无法读取附件。</p> : <AttachmentPanel files={attachments.data} user={user.id}/>}
      <Link prefetch={false} href="/records" className="text-button">前往健康记录上传附件</Link>
    </section>}
  </IndependentShell>;
}

import type { Metadata } from "next";
import { CommandForm } from "@/features/independent/command-form";
import { requireIndependentSession } from "@/features/independent/session";
import { IndependentShell } from "@/features/independent/shell";

export const metadata: Metadata = { title: "双人配对" };

export default async function PairingPage() {
  const { client } = await requireIndependentSession();
  const [pair, invitation] = await Promise.all([
    client.from("pairings").select("id").is("ended_at", null).maybeSingle(),
    client.from("pairing_invitations").select("id,expires_at").eq("status", "pending")
      .gt("expires_at", new Date().toISOString()).maybeSingle(),
  ]);
  return <IndependentShell page="/pairing" title="双人配对">
    {pair.error || invitation.error ? <p role="alert">暂时无法读取配对状态。</p> : pair.data ?
      <section className="card health-setting-card">
        <h2>已配对</h2>
        <p>配对后，双方档案仍保持私有。你可以单独授权一条记录。</p>
        <details>
          <summary>解除配对</summary>
          <p>解除后双方将失去共享记录及其附件的访问，本人的数据会保留。</p>
          <CommandForm command="unpair" id={pair.data.id} submit="确认解除配对"/>
        </details>
      </section> : <>
        <section className="card health-setting-card">
          <h2>邀请对方</h2>
          {invitation.data ? <>
            <p>已有待处理的邀请，有效期至 <time dateTime={invitation.data.expires_at}>
              {new Date(invitation.data.expires_at).toISOString().slice(0, 16).replace("T", " ")} UTC
            </time>。</p>
            <CommandForm command="cancel" id={invitation.data.id} submit="撤销邀请"/>
          </> : null}
          <CommandForm command="invite" submit="创建 24 小时邀请码" disabled={!!invitation.data}>
            <label className="field">对方注册使用的邮箱<input name="email" type="email" maxLength={254} required/></label>
          </CommandForm>
        </section>
        <section className="card health-setting-card">
          <h2>处理邀请</h2>
          <CommandForm command="accept" submit="接受邀请">
            <label className="field">邀请码<input name="code" required minLength={64} maxLength={64} autoComplete="off" spellCheck={false}/></label>
          </CommandForm>
          <details>
            <summary>拒绝邀请</summary>
            <CommandForm command="decline" submit="拒绝此邀请">
              <label className="field">要拒绝的邀请码<input name="code" required minLength={64} maxLength={64} autoComplete="off" spellCheck={false}/></label>
            </CommandForm>
          </details>
        </section>
      </>}
  </IndependentShell>;
}

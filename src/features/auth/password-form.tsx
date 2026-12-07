"use client";

import { useActionState } from "react";
import { finishPasswordFlow, requestPasswordRecovery, type PasswordState } from "./password-actions";

export function PasswordForm({ mode, handoffAvailable = true }: { mode: "request" | "set"; handoffAvailable?: boolean }) {
  const [state, action, pending] = useActionState<PasswordState, FormData>(
    mode === "request" ? requestPasswordRecovery : finishPasswordFlow, { status: "idle", message: "" },
  );
  if (state.status === "done") return <p className="form-message" role="status">{state.message}</p>;
  if (mode === "set" && !handoffAvailable) return <p className="form-message" role="alert">
    {state.message || "此链接无法使用。请申请新链接或联系邀请人。"}
  </p>;
  return <form className="login-form" action={action}>
    {state.status === "error" && <p className="form-message" role="alert">{state.message}</p>}
    {mode === "request" ? <div className="field">
      <label htmlFor="recovery-email">邮箱地址</label>
      <input id="recovery-email" type="email" name="email" autoComplete="email" maxLength={254} required />
    </div> : <>
      <div className="field"><label htmlFor="new-password">新密码</label>
        <input id="new-password" type="password" name="password" autoComplete="new-password" minLength={12} required /></div>
      <div className="field"><label htmlFor="confirm-password">确认新密码</label>
        <input id="confirm-password" type="password" name="confirmation" autoComplete="new-password" minLength={12} required /></div>
    </>}
    <button className="primary-button" disabled={pending}>{mode === "request" ? "发送重设邮件" : "设置密码"}</button>
  </form>;
}

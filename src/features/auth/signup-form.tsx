"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { signup } from "./signup-actions";

export function SignupForm() {
  const [message, action, pending] = useActionState(signup, "");
  return <form action={action} className="login-form">
    <h1>注册独立账号</h1>
    <label className="field">邮箱<input name="email" type="email" autoComplete="email" maxLength={254} required/></label>
    <label className="field">密码<input name="password" type="password" autoComplete="new-password" minLength={12} required/></label>
    <label className="field">确认密码<input name="confirmation" type="password" autoComplete="new-password" minLength={12} required/></label>
    {message && <p role="status" className="form-message">{message}</p>}
    <Button disabled={pending} type="submit">{pending ? "正在提交…" : "发送确认邮件"}</Button>
  </form>;
}

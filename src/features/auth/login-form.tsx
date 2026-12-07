"use client";

import { useActionState } from "react";
import Link from "next/link";
import { login, type LoginState } from "./actions";
import { Button } from "@/components/ui/button";

export function LoginForm({ configured, registration = false }: { configured: boolean; registration?: boolean }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(login, { error: "" });
  return <form action={action} className="login-form">
    <span className="eyebrow">WELCOME BACK</span><h2 className="serif">欢迎回来</h2>
    <p>使用你自己的账号登录。</p>
    {!configured && <div className="form-message" role="status">登录服务尚未配置。</div>}
    {state.error && <div className="form-message" role="alert">{state.error}{state.diagnostic && <div className="login-diagnostic">诊断：{state.diagnostic.code} · 状态 {state.diagnostic.status ?? "无"} · {state.diagnostic.description}</div>}</div>}
    <div className="field"><label htmlFor="email">邮箱地址</label><input id="email" name="email" type="email" autoComplete="username" placeholder="请输入邮箱" required disabled={!configured || pending}/></div>
    <div className="field"><label htmlFor="password">密码</label><input id="password" name="password" type="password" autoComplete="current-password" placeholder="请输入密码" required disabled={!configured || pending}/></div>
    <Button type="submit" className="primary-button" disabled={!configured || pending}>{pending ? "正在登录…" : "登录"}</Button>
    {registration && <Link href="/auth/signup" prefetch={false} className="form-note">注册独立账号</Link>}
    <Link href="/auth/recovery" prefetch={false} className="form-note">忘记密码</Link>
  </form>;
}

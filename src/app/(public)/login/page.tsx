import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { LoginForm } from "@/features/auth/login-form";
import { getAuthConfig, getCurrentUser } from "@/lib/server/auth";
import { independentAccounts } from "@/lib/server/auth-session";

export const metadata: Metadata = { title: "登录" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ logout?: string | string[] }> }) {
  await connection();
  const unconfirmedLogout = (await searchParams).logout === "unconfirmed";
  if (!unconfirmedLogout && await getCurrentUser()) redirect("/");
  return <main className="login-page">
    <section className="login-art">
      <div className="brand"><span className="brand-mark" aria-hidden="true">h</span><span className="brand-title">Our Little Health</span></div>
      <div className="login-mark" role="img" aria-label="Placeholder illustration"/>
      <h1 className="serif">私人健康档案</h1>
    </section>
    <section className="login-form-wrap">
      {unconfirmedLogout && <p className="form-message" role="alert">登录服务尚未确认原会话已结束。如需立即撤销，请联系管理员。</p>}
      <LoginForm configured={!!getAuthConfig()} registration={independentAccounts()}/>
    </section>
  </main>;
}

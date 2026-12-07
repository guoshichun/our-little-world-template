import Link from "next/link";
import { cookies } from "next/headers";
import { PasswordForm } from "@/features/auth/password-form";
import { HANDOFF_COOKIE, parseHandoff } from "@/features/auth/password-flow";

export const metadata = { title: "设置密码", referrer: "same-origin" as const };

export default async function SetPasswordPage() {
  const handoff = parseHandoff((await cookies()).get(HANDOFF_COOKIE)?.value ?? "");
  return <main className="login-form-wrap">
    <h1>设置密码</h1>
    <PasswordForm mode="set" handoffAvailable={!!handoff} />
    <Link href="/login">返回登录</Link>
  </main>;
}

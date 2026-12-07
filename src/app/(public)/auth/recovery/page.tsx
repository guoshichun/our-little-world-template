import Link from "next/link";
import { PasswordForm } from "@/features/auth/password-form";

export const metadata = { title: "重设密码", referrer: "same-origin" as const };

export default function RecoveryPage() {
  return <main className="login-form-wrap">
    <h1>重设密码</h1>
    <PasswordForm mode="request" />
    <Link href="/login">返回登录</Link>
  </main>;
}

import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { independentAccounts } from "@/lib/server/auth-session";
import { confirmSignup } from "@/features/auth/signup-actions";
import { SignupForm } from "@/features/auth/signup-form";
import { SIGNUP_PROOF_COOKIE } from "@/features/auth/password-flow";

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ invalid?: string }> }) {
  await connection();
  if (!independentAccounts()) notFound();
  const confirm = (await cookies()).has(SIGNUP_PROOF_COOKIE);
  return <main className="login-form-wrap">
    {(await searchParams).invalid === "1" && <p role="alert">此邮箱确认链接无效或已使用。</p>}
    {confirm ? <form className="login-form" action={confirmSignup}>
      <h1>确认注册邮箱</h1>
      <button type="submit" className="primary-button">确认邮箱</button>
    </form> : <SignupForm/>}
    <Link href="/login">返回登录</Link>
  </main>;
}

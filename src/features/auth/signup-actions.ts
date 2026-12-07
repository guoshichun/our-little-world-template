"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { independentAccounts } from "@/lib/server/auth-session";
import { authSiteOrigin, emailProof, SIGNUP_PROOF_COOKIE, signupCookieOptions, temporaryAuthClient } from "./password-flow";

export async function signup(_message: string, data: FormData) {
  const origin = authSiteOrigin();
  const email = data.get("email");
  const password = data.get("password");
  if (!independentAccounts() || !origin) return "注册暂不可用。";
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== "string" || password.length < 12 || new TextEncoder().encode(password).length > 72 ||
      password !== data.get("confirmation")) return "请核对邮箱及两次密码。密码至少 12 个字符，最多 72 字节。";
  const client = temporaryAuthClient();
  if (!client) return "注册暂不可用。";
  const result = await client.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: `${origin}/auth/confirm` } })
    .catch(() => null);
  if (result?.data.session) {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    return "注册环境未启用邮件确认，请联系管理员。";
  }
  if (!result || (result.error?.status ?? 0) >= 500) return "注册暂不可用，请稍后重试。";
  return "如果该邮箱可以注册，你会收到确认邮件。确认后可返回登录。";
}

export async function confirmSignup() {
  const origin = authSiteOrigin();
  const store = await cookies();
  const proof = store.get(SIGNUP_PROOF_COOKIE)?.value ?? "";
  if (!origin || !independentAccounts()) redirect("/login");
  store.set(SIGNUP_PROOF_COOKIE, "", signupCookieOptions(origin, 0));
  const client = temporaryAuthClient();
  if (!client || !emailProof.test(proof)) redirect("/auth/signup?invalid=1");
  const result = await client.auth.verifyOtp({ type: "signup", token_hash: proof }).catch(() => null);
  if (result?.error || !result?.data.user?.email_confirmed_at) redirect("/auth/signup?invalid=1");
  if (result.data.session) await client.auth.signOut({ scope: "local" }).catch(() => undefined);
  redirect("/login?confirmed=1");
}

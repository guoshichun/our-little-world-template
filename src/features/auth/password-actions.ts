"use server";

import { cookies } from "next/headers";
import { after } from "next/server";
import { accountAccess } from "@/lib/server/auth-session";
import { authSiteOrigin, HANDOFF_COOKIE, handoffCookieOptions, parseHandoff, temporaryAuthClient } from "./password-flow";

export type PasswordState = { status: "idle" | "done" | "error"; message: string };

export async function requestPasswordRecovery(_previous: PasswordState, form: FormData): Promise<PasswordState> {
  const raw = form.get("email");
  const email = typeof raw === "string" ? raw.trim() : "";
  const origin = authSiteOrigin();
  if (origin && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    after(async () => {
      try {
        await temporaryAuthClient()?.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/auth/confirm` });
      } catch {
        // Delivery failures and provider latency are private to the background task.
      }
    });
  }
  return { status: "done", message: "如果此邮箱可以重设密码，你会收到一封邮件。" };
}

export async function finishPasswordFlow(_previous: PasswordState, form: FormData): Promise<PasswordState> {
  const password = form.get("password");
  if (typeof password !== "string" || password.length < 12 || new TextEncoder().encode(password).length > 72 ||
      password !== form.get("confirmation")) {
    return { status: "error", message: "请输入至少 12 个字符、最多 72 字节的密码，并确认两次输入一致。" };
  }
  const failure = { status: "error", message: "此链接无法使用。请申请新链接或联系邀请人。" } as const;
  const origin = authSiteOrigin();
  const client = temporaryAuthClient();
  if (!origin || !client) return failure;
  const store = await cookies();
  const proof = parseHandoff(store.get(HANDOFF_COOKIE)?.value ?? "");
  if (!proof) return failure;
  store.set(HANDOFF_COOKIE, "", handoffCookieOptions(origin, 0));

  let sessionIssued = false;
  let passwordUpdated = false;
  let revocationConfirmed = false;
  try {
    const verified = await client.auth.verifyOtp(proof);
    sessionIssued = !!verified.data.session;
    if (verified.error || !sessionIssued || !verified.data.user) return failure;
    const { data, error } = await client.auth.getUser();
    if (error || data.user?.id !== verified.data.user.id || await accountAccess(client, data.user.id) !== "allowed") return failure;
    const update = await client.auth.updateUser({ password });
    if (update.error) return failure;
    passwordUpdated = true;
  } catch {
    return failure;
  } finally {
    if (sessionIssued) {
      try {
        const { error } = await client.auth.signOut({ scope: passwordUpdated ? "global" : "local" });
        revocationConfirmed = !error;
      } catch {
        // The temporary session never enters the browser. Surface a failed global revoke below.
      }
    }
  }
  return revocationConfirmed
    ? { status: "done", message: "密码已设置。请使用新密码登录。" }
    : { status: "error", message: "密码已设置，但旧会话撤销尚未确认。请联系管理员。" };
}

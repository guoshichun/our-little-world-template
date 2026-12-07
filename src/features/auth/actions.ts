"use server";

import { redirect } from "next/navigation";
import { isAuthError, type AuthError } from "@supabase/supabase-js";
import { clearAuthCookies, createSupabaseServerClient, getAuthConfig, hasAuthSessionCookie } from "@/lib/server/auth";
import { accountAccess } from "@/lib/server/auth-session";

type LoginDiagnostic = { code: string; status: number | null; description: string };
export type LoginState = { error: string; diagnostic?: LoginDiagnostic };

function failure(error: string, code: string, status: number | null, description: string): LoginState {
  return {
    error,
    ...(process.env.NODE_ENV === "development"
      ? { diagnostic: { code, status, description } }
      : {}),
  };
}

function authFailure(error: unknown, verifyingSession = false): LoginState {
  const authError: AuthError | null = isAuthError(error) ? error : null;
  const code = authError?.code && /^[a-z][a-z0-9_]{0,60}$/.test(authError.code)
    ? authError.code
    : "unknown_auth_error";
  const status = typeof authError?.status === "number" ? authError.status : null;

  if (authError?.name === "AuthRetryableFetchError" && status === 0) {
    return failure("无法连接登录服务，请检查网络和 Supabase 项目地址。", "network_error", status, "连接或域名解析失败");
  }
  if (authError?.name === "AuthRetryableFetchError") {
    return failure("登录服务暂时不可用，请稍后重试。", code, status, "登录服务暂时不可用");
  }
  if (verifyingSession) {
    return failure("登录已提交，但会话验证失败，请重试。", code, status, "会话或 Cookie 验证失败");
  }
  if (code === "invalid_credentials") {
    return failure("邮箱或密码不正确，请核对后重试。", code, status, "账号凭据未被识别");
  }
  if (code === "email_not_confirmed") {
    return failure("邮箱尚未确认，请先完成邮箱验证。", code, status, "邮箱未确认");
  }
  if (code === "bad_jwt" || code === "invalid_api_key" || status === 401 || status === 403) {
    return failure("Supabase 拒绝了登录请求，请核对项目地址和 Publishable Key。", code, status, "项目地址或 API Key 可能不匹配");
  }
  return failure("登录服务返回错误，请稍后重试。", code, status, "其他 Supabase Auth 错误");
}

export async function login(_state: LoginState, formData: FormData): Promise<LoginState> {
  const config = getAuthConfig();
  if (!config) return failure("网站尚未完成 Supabase 配置。", "configuration_missing", null, "缺少必需的环境变量");
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: "请输入邮箱和密码。" };

  let signedInClient: Awaited<ReturnType<typeof createSupabaseServerClient>> = null;
  try {
    const client = await createSupabaseServerClient();
    if (!client) return failure("网站尚未完成 Supabase 配置。", "configuration_missing", null, "无法建立服务端客户端");
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) return authFailure(error);
    signedInClient = client;
    if (!data.user) return failure("登录后未取得用户信息，请重试。", "session_missing", null, "登录响应缺少用户信息");

    // A fresh client must read the cookies written by signInWithPassword.
    // Only getUser() supplies a server-verified identity for authorization.
    const verificationClient = await createSupabaseServerClient();
    if (!verificationClient) return failure("会话验证失败，请重试。", "session_missing", null, "无法读取登录 Cookie");
    const { data: verified, error: verificationError } = await verificationClient.auth.getUser();
    if (verificationError || verified.user?.id !== data.user.id) {
      return verificationError
        ? authFailure(verificationError, true)
        : failure("会话未能保存，请重试。", "session_missing", null, "会话或 Cookie 未能保存");
    }
    const access = await accountAccess(verificationClient, verified.user.id);
    if (access === "denied") {
      return failure("该账号没有访问权限。", "access_denied", 403, "该账号未获业务授权");
    }
    if (access === "unavailable") {
      return failure("暂时无法验证账号权限，请稍后重试。", "authorization_unavailable", 503, "业务授权查询未完成");
    }
    signedInClient = null;
  } catch (error) {
    return authFailure(error);
  } finally {
    if (signedInClient) {
      await signedInClient.auth.signOut({ scope: "local" }).catch(() => undefined);
      await clearAuthCookies(config.url);
    }
  }
  redirect("/");
}

export async function logout() {
  const config = getAuthConfig();
  let confirmed = false;
  try {
    if (config) {
      confirmed = !await hasAuthSessionCookie();
      if (!confirmed) {
        const client = await createSupabaseServerClient();
        if (client) {
          const { error } = await client.auth.signOut({ scope: "local" });
          confirmed = !error;
        }
      }
    }
  } catch {
    // Browser cleanup still runs. The redirect distinguishes unconfirmed revocation.
  }
  if (config) await clearAuthCookies(config.url);
  redirect(confirmed && config ? "/login" : "/login?logout=unconfirmed");
}

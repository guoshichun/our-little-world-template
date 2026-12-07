import "server-only";
import type { CookieOptions } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { demoMode } from "./demo-mode.mjs";
import { authSupabaseOrigin } from "./deployment-target.mjs";

export const AUTH_COOKIE_NAME = "olh-auth-token";

export { demoMode };

export function independentAccounts() {
  if (demoMode(process.env)) return true;
  return process.env.OLH_ACCOUNT_MODE === "independent" && !!authSupabaseOrigin(process.env);
}

export function getAuthConfig() {
  const url = authSupabaseOrigin(process.env);
  const publishableKey = process.env.OLH_SUPABASE_PUBLISHABLE_KEY;
  return url && publishableKey ? { url, publishableKey } : null;
}

export function authCookieOptions(url: string, options: CookieOptions = {}): CookieOptions {
  return {
    ...options,
    httpOnly: true,
    secure: new URL(url).protocol === "https:",
    sameSite: "lax",
    path: "/",
    // The SSR SDK supplies its own max-age. Cap positive writes, preserving deletions.
    maxAge: options.maxAge === 0 ? 0 : 7 * 24 * 60 * 60,
  };
}

export function isAuthCookie(name: string) {
  return name === AUTH_COOKIE_NAME || name.startsWith(`${AUTH_COOKIE_NAME}.`) ||
    name.startsWith(`${AUTH_COOKIE_NAME}-`);
}

export async function accountAccess(client: SupabaseClient<Database>, verifiedUserId: string) {
  try {
    const table = independentAccounts() ? "profiles" : "authorized_users";
    const { data, error } = await client.from(table).select("user_id").eq("user_id", verifiedUserId)
      .abortSignal(AbortSignal.timeout(5000)).retry(false).maybeSingle();
    if (error) return "unavailable";
    return data?.user_id === verifiedUserId ? "allowed" : "denied";
  } catch {
    return "unavailable";
  }
}

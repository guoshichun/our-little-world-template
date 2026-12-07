import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getAuthConfig } from "@/lib/server/auth-session";
import { authSiteOrigin as configuredSiteOrigin } from "@/lib/server/deployment-target.mjs";

export const HANDOFF_COOKIE = "olh-password-handoff";
export const HANDOFF_PATH = "/auth/set-password";
export const SIGNUP_PROOF_COOKIE = "olh-signup-proof";
export const SIGNUP_PATH = "/auth/signup";
export const emailProof = /^[A-Za-z0-9_-]{32,256}$/;

export function authSiteOrigin() {
  return configuredSiteOrigin(process.env);
}

export function parseHandoff(value: string) {
  const match = /^(invite|recovery):([A-Za-z0-9_-]{32,256})$/.exec(value);
  if (!match) return null;
  const type = match[1] === "invite" ? "invite" as const : "recovery" as const;
  return { type, token_hash: match[2] };
}

export function handoffCookieOptions(origin: string, maxAge = 300) {
  return { httpOnly: true, secure: origin.startsWith("https:"), sameSite: "lax" as const,
    path: HANDOFF_PATH, maxAge };
}

export function signupCookieOptions(origin: string, maxAge = 300) {
  return { ...handoffCookieOptions(origin, maxAge), path: SIGNUP_PATH };
}

export function temporaryAuthClient() {
  const config = getAuthConfig();
  if (!config) return null;
  return createClient(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

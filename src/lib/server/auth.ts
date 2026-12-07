import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServerClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { demoUser } from "@/features/demo/memory.mjs";
import { AUTH_COOKIE_NAME, accountAccess, authCookieOptions, demoMode, getAuthConfig, isAuthCookie } from "./auth-session";

export { getAuthConfig };

export async function createSupabaseServerClient() {
  const config = getAuthConfig();
  if (!config) return null;
  const cookieStore = await cookies();
  return createServerClient<Database>(config.url, config.publishableKey, {
    cookieOptions: { name: AUTH_COOKIE_NAME, ...authCookieOptions(config.url) },
    cookies: {
      getAll() { return cookieStore.getAll(); },
      setAll(toSet) {
        try {
          toSet.forEach(({ name, value, options }) => cookieStore.set(name, value, authCookieOptions(config.url, options)));
        } catch {
          // Server Components cannot write cookies. proxy.ts refreshes sessions.
        }
      },
    },
  });
}

export async function getCurrentUser(): Promise<User | null> {
  if (demoMode(process.env)) return demoUser as User;
  try {
    const client = await createSupabaseServerClient();
    if (!client) return null;
    const { data, error } = await client.auth.getUser();
    if (error || !data.user || await accountAccess(client, data.user.id) !== "allowed") return null;
    return data.user;
  } catch {
    return null;
  }
}

export async function clearAuthCookies(url: string) {
  const store = await cookies();
  for (const { name } of store.getAll()) {
    if (isAuthCookie(name)) store.set(name, "", authCookieOptions(url, { maxAge: 0 }));
  }
}

export async function hasAuthSessionCookie() {
  const store = await cookies();
  return store.getAll().some(({ name }) => isAuthCookie(name) && !name.endsWith("-code-verifier"));
}

export async function requireAllowedUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

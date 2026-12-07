import "server-only";
import { notFound, redirect } from "next/navigation";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { demoClient, demoUser } from "@/features/demo/memory.mjs";
import { createSupabaseServerClient } from "@/lib/server/auth";
import { accountAccess, demoMode, independentAccounts } from "@/lib/server/auth-session";
import type { Database } from "@/types/database";

export async function independentSession() {
  if (demoMode(process.env)) {
    return { client: demoClient() as unknown as SupabaseClient<Database>, user: demoUser as User };
  }
  if (!independentAccounts()) return null;
  try {
    const client = await createSupabaseServerClient();
    if (!client) return null;
    const { data, error } = await client.auth.getUser();
    if (error || !data.user || await accountAccess(client, data.user.id) !== "allowed") return null;
    return { client, user: data.user };
  } catch {
    return null;
  }
}

export async function requireIndependentSession() {
  if (!independentAccounts()) notFound();
  const session = await independentSession();
  if (!session) redirect("/login");
  return session;
}

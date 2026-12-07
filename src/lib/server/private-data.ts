import "server-only";
import { createSupabaseServerClient, getCurrentUser } from "./auth";

export async function privateApiContext() {
  const user = await getCurrentUser();
  if (!user) return null;
  const client = await createSupabaseServerClient();
  return client ? { user, client } : null;
}

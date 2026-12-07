import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { demoMode } from "@/lib/server/demo-mode.mjs";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";

export async function loadAttachments(client: SupabaseClient<Database>, records?: string[]) {
  if (records?.length === 0 || (!attachmentTarget(process.env) && !demoMode(process.env))) return { data: [], error: null };
  const list = client.from("health_attachments")
    .select("id,owner_user_id,record_id,file_name,mime,byte_size,status,created_at")
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(100);
  if (records) list.in("record_id", records);
  return list.abortSignal(AbortSignal.timeout(5000)).retry(false);
}

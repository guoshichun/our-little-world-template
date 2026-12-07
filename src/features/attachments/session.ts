import "server-only";
import { independentSession } from "@/features/independent/session";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import { uuid } from "./limits";

export type AttachmentActor = { user: string; sid: string; expires: number };

export async function attachmentActor(): Promise<AttachmentActor | null> {
  if (!attachmentTarget(process.env)) return null;
  const session = await independentSession();
  if (!session) return null;
  try {
    const { data, error } = await session.client.auth.getClaims();
    const claims = data?.claims;
    const sid = claims?.session_id;
    if (error || !claims || claims.sub !== session.user.id || claims.role !== "authenticated" ||
        typeof sid !== "string" || !uuid.test(sid) || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return { user: session.user.id, sid, expires: claims.exp };
  } catch {
    return null;
  }
}

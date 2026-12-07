import "server-only";
import { Pool } from "pg";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import type { AttachmentActor } from "./session";
import type { AttachmentMime } from "./limits";

export type StoredObject = { id: string; object_key: string };
export type ResolvedAttachment = StoredObject & {
  file_name: string; mime: AttachmentMime; byte_size: number; sha256: string; scope: string;
};
type UploadInfo = { name: string; mime: AttachmentMime; size: number; digest: string };

let pool: Pool | undefined;

function database() {
  const target = attachmentTarget(process.env);
  if (!target) throw new Error("Attachment configuration unavailable");
  if (!pool) {
    pool = new Pool({ connectionString: target.dbUrl, ssl: target.ssl, max: 4, connectionTimeoutMillis: 3500,
      statement_timeout: 5000, idleTimeoutMillis: 10000 });
    pool.on("error", () => { /* Unused connections may close when the local stack stops. */ });
  }
  return pool;
}

export async function resolveAttachment(actor: AttachmentActor, id: string) {
  return (await database().query<ResolvedAttachment>(
    "select * from olh_private.attachment_resolve($1,$2,$3)", [actor.user, actor.sid, id],
  )).rows[0];
}

export async function reserveAttachment(actor: AttachmentActor, record: string, id: string, info: UploadInfo) {
  return (await database().query<StoredObject>(
    "select * from olh_private.attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8)",
    [actor.user, actor.sid, record, info.name, info.mime, info.size, info.digest, id],
  )).rows[0];
}

export async function finishUpload(actor: AttachmentActor, object: StoredObject) {
  return (await database().query<{ ok: boolean }>(
    "select olh_private.attachment_finish_upload($1,$2,$3,$4) as ok", [actor.user, actor.sid, object.id, object.object_key],
  )).rows[0].ok;
}

export async function beginDelete(actor: AttachmentActor, id: string) {
  return (await database().query<StoredObject & { status: string }>(
    "select * from olh_private.attachment_begin_delete($1,$2,$3)", [actor.user, actor.sid, id],
  )).rows[0];
}

export async function abandonUpload(object: StoredObject) {
  return (await database().query<{ ok: boolean }>(
    "select olh_private.attachment_abandon($1,$2) as ok", [object.id, object.object_key],
  )).rows[0].ok;
}

export async function finishDelete(object: StoredObject) {
  return (await database().query<{ ok: boolean }>(
    "select olh_private.attachment_finish_delete($1,$2) as ok", [object.id, object.object_key],
  )).rows[0].ok;
}

export async function cleanupQueue(actor: AttachmentActor) {
  return (await database().query<StoredObject>(
    "select * from olh_private.attachment_cleanup_owner($1,$2)", [actor.user, actor.sid],
  )).rows;
}

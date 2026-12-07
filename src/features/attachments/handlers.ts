import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { after } from "next/server";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import { boundedBytes } from "@/lib/server/http";
import { attachmentActor, type AttachmentActor } from "./session";
import { abandonUpload, beginDelete, cleanupQueue, finishDelete, finishUpload, reserveAttachment, resolveAttachment, type StoredObject } from "./catalog";
import { deleteObject, readObject, writeObject } from "./storage";
import { attachmentName, validAttachment } from "./validate";
import { issueTicket, validTicket, type AttachmentUse } from "./tickets";
import { attachmentTypes, maxAttachmentBytes, uuid, type AttachmentMime } from "./limits";

const responseHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "CDN-Cache-Control": "private, no-store",
  "Vercel-CDN-Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const failure = (status: number, message: string) => Response.json({ message }, { status, headers: responseHeaders });
const missing = () => failure(404, "附件或健康记录不可用。");
const unavailable = () => failure(503, "附件服务暂不可用，请稍后重试。");
const unsigned = () => failure(401, "请先登录。");
const noContent = () => new Response(null, { status: 204, headers: responseHeaders });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function sameOrigin(request: Request, site: string) {
  return request.headers.get("origin") === site && request.headers.get("host") === new URL(site).host;
}

function parseUse(request: Request): AttachmentUse | null {
  const values = new URL(request.url).searchParams.getAll("use");
  return values.length === 1 && (values[0] === "preview" || values[0] === "download") ? values[0] : null;
}

async function removeStoredObject(object: StoredObject) {
  // Retry once when the object store's first response is ambiguous.
  try { await deleteObject(object.object_key); }
  catch { await deleteObject(object.object_key); }
  if (!await finishDelete(object)) throw new Error("Could not complete attachment deletion");
}

export async function reconcileAttachments(actor: AttachmentActor) {
  const queue = await cleanupQueue(actor);
  const results = await Promise.allSettled(queue.map(removeStoredObject));
  return results.every(result => result.status === "fulfilled");
}

export async function reconcileRequest(request: Request) {
  const target = attachmentTarget(process.env);
  if (!target) return unavailable();
  if (!sameOrigin(request, target.site)) return failure(403, "请求来源不匹配。");
  const actor = await attachmentActor();
  if (!actor) return unsigned();
  try { return await reconcileAttachments(actor) ? noContent() : unavailable(); }
  catch { return unavailable(); }
}

export async function uploadAttachment(request: Request, record: string) {
  const target = attachmentTarget(process.env);
  if (!target) return unavailable();
  if (!sameOrigin(request, target.site)) return failure(403, "请求来源不匹配。");
  const actor = await attachmentActor();
  if (!actor) return unsigned();
  if (!uuid.test(record)) return missing();
  const mimetype = request.headers.get("content-type") ?? "";
  if (!Object.hasOwn(attachmentTypes, mimetype)) return failure(415, "请选择 PDF、JPG、PNG 或 WebP 文件。");
  const mime = mimetype as AttachmentMime;
  const name = attachmentName(request.headers.get("x-olh-file-name") ?? "", mime);
  if (!name) return failure(400, "文件名或扩展名不符合要求。");
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = await boundedBytes(request, maxAttachmentBytes); }
  catch (error) {
    return error instanceof Error && error.message === "TOO_LARGE" ? failure(413, "单个附件最多 3 MiB。") : failure(400, "无法读取上传文件。");
  }
  if (!await validAttachment(bytes, mime)) return failure(415, "文件内容与类型不符或无法完整解码。");
  after(async () => { await reconcileAttachments(actor).catch(() => undefined); });

  let reservation: StoredObject | undefined;
  try {
    const sha256 = digest(bytes);
    reservation = await reserveAttachment(actor, record, randomUUID(), { name, mime, size: bytes.byteLength, digest: sha256 });
    if (!reservation) return missing();
    await writeObject(reservation.object_key, bytes, mime);
    const stored = await readObject(reservation.object_key);
    if (!stored || stored.mime !== mime || stored.bytes.byteLength !== bytes.byteLength || digest(stored.bytes) !== sha256 ||
        !await finishUpload(actor, reservation)) throw new Error("Upload not verified");
    return Response.json({ id: reservation.id }, { status: 201, headers: responseHeaders });
  } catch {
    if (reservation) {
      try {
        if (await abandonUpload(reservation)) await removeStoredObject(reservation);
      } catch {
        // Expired reservations and delete_pending rows remain invisible and retry from the owner's queue.
      }
    }
    return unavailable();
  }
}

export async function requestAccess(request: Request, id: string) {
  const target = attachmentTarget(process.env);
  if (!target) return unavailable();
  if (!sameOrigin(request, target.site)) return failure(403, "请求来源不匹配。");
  const actor = await attachmentActor();
  if (!actor) return unsigned();
  const use = parseUse(request);
  if (!uuid.test(id) || !use) return missing();
  try {
    const resolved = await resolveAttachment(actor, id);
    if (!resolved) return missing();
    return Response.json({ ticket: issueTicket(target.ticketKey, actor, id, use, resolved.scope) },
      { headers: responseHeaders });
  } catch { return unavailable(); }
}

function requestedRange(raw: string, size: number) {
  const match = /^bytes=(\d{0,8})-(\d{0,8})$/.exec(raw);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

export async function getAttachment(request: Request, id: string) {
  const target = attachmentTarget(process.env);
  if (!target) return unavailable();
  const actor = await attachmentActor();
  if (!actor) return unsigned();
  const use = parseUse(request);
  const ticket = request.headers.get("x-olh-attachment-ticket");
  if (!uuid.test(id) || !use || !ticket) return missing();
  try {
    const mapped = await resolveAttachment(actor, id);
    if (!mapped || !validTicket(ticket, target.ticketKey, actor, id, use, mapped.scope)) return missing();
    const stored = await readObject(mapped.object_key);
    if (!stored) return missing();
    if (stored.mime !== mapped.mime || stored.bytes.byteLength !== mapped.byte_size || digest(stored.bytes) !== mapped.sha256) return unavailable();

    const current = await resolveAttachment(actor, id);
    if (!current || current.object_key !== mapped.object_key || current.sha256 !== mapped.sha256 || current.scope !== mapped.scope ||
        !validTicket(ticket, target.ticketKey, actor, id, use, current.scope)) return missing();

    const rangeHeader = request.headers.get("range");
    const range = rangeHeader ? requestedRange(rangeHeader, mapped.byte_size) : null;
    if (rangeHeader && !range) return new Response(null, { status: 416, headers: {
      ...responseHeaders, "Content-Range": `bytes */${mapped.byte_size}`,
    } });
    const body = range ? stored.bytes.subarray(range.start, range.end + 1) : stored.bytes;
    const encodedName = encodeURIComponent(mapped.file_name).replace(/['()*]/g, character => "%" + character.charCodeAt(0).toString(16));
    const headers = {
      ...responseHeaders, "Content-Type": mapped.mime, "Content-Length": String(body.byteLength),
      "Content-Disposition": `${use === "download" ? "attachment" : "inline"}; filename*=UTF-8''${encodedName}`,
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${mapped.byte_size}` } : {}),
    };
    return new Response(request.method === "HEAD" ? null : body, { status: range ? 206 : 200, headers });
  } catch { return unavailable(); }
}

export async function removeAttachment(request: Request, id: string) {
  const target = attachmentTarget(process.env);
  if (!target) return unavailable();
  if (!sameOrigin(request, target.site)) return failure(403, "请求来源不匹配。");
  const actor = await attachmentActor();
  if (!actor) return unsigned();
  if (!uuid.test(id)) return missing();
  try {
    const object = await beginDelete(actor, id);
    if (!object) return missing();
    if (object.status !== "deleted") await removeStoredObject(object);
    return noContent();
  } catch { return unavailable(); }
}

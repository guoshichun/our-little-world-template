import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AttachmentActor } from "./session";

export type AttachmentUse = "preview" | "download";

function digest(key: string, actor: AttachmentActor, id: string, use: AttachmentUse, scope: string, expiry: number) {
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(JSON.stringify(["olh-attachment-v1", actor.user, actor.sid, id, use, scope, expiry])).digest();
}

export function issueTicket(key: string, actor: AttachmentActor, id: string, use: AttachmentUse, scope: string) {
  const expiry = Math.min(Math.floor(Date.now() / 1000) + 60, actor.expires);
  return expiry + "." + digest(key, actor, id, use, scope, expiry).toString("base64url");
}

export function validTicket(ticket: string, key: string, actor: AttachmentActor, id: string, use: AttachmentUse, scope: string) {
  const parts = /^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(ticket);
  if (!parts) return false;
  const expiry = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  const signature = Buffer.from(parts[2], "base64url");
  return expiry > now && expiry <= now + 60 && expiry <= actor.expires &&
    signature.toString("base64url") === parts[2] && timingSafeEqual(digest(key, actor, id, use, scope, expiry), signature);
}

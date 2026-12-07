import "server-only";
import { attachmentTarget } from "@/lib/server/deployment-target.mjs";
import { boundedBytes } from "@/lib/server/http";
import { maxAttachmentBytes, type AttachmentMime } from "./limits";

const bucket = "olh-private-attachments";

async function storage(key: string, method: "GET" | "POST" | "DELETE", bytes?: Uint8Array<ArrayBuffer>, mime?: AttachmentMime) {
  const target = attachmentTarget(process.env);
  const credential = process.env.OLH_ATTACHMENT_STORAGE_KEY;
  if (!target || !credential || !/^[0-9a-f]{32}\/[0-9a-f]{32}$/.test(key)) throw new Error("Storage unavailable");
  const path = method === "DELETE" ? `object/${bucket}` : `object/${method === "GET" ? "authenticated/" : ""}${bucket}/${key}`;
  return fetch(`${target.api}/storage/v1/${path}`, { method, cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(8000), headers: {
      apikey: credential,
      ...(credential.startsWith("sb_secret_") ? {} : { Authorization: `Bearer ${credential}` }),
      ...(method === "POST" ? { "Content-Type": mime!, "x-upsert": "false", "Cache-Control": "no-store" } : {}),
      ...(method === "DELETE" ? { "Content-Type": "application/json" } : {}),
    }, body: method === "DELETE" ? JSON.stringify({ prefixes: [key] }) : bytes });
}

async function isMissing(response: Response) {
  if (response.status !== 400 && response.status !== 404) return false;
  try {
    const result = await response.json();
    return String(result.statusCode) === "404" && ["not_found", "NoSuchKey"].includes(result.error);
  } catch { return false; }
}

export async function writeObject(key: string, bytes: Uint8Array<ArrayBuffer>, mime: AttachmentMime) {
  const response = await storage(key, "POST", bytes, mime);
  await response.body?.cancel();
  if (!response.ok) throw new Error("Upload unavailable");
}

export async function readObject(key: string) {
  const response = await storage(key, "GET");
  if (response.ok) return {
    mime: response.headers.get("content-type")?.split(";")[0],
    bytes: await boundedBytes(response, maxAttachmentBytes),
  };
  if (await isMissing(response)) return null;
  await response.body?.cancel();
  throw new Error("Object unavailable");
}

export async function deleteObject(key: string) {
  const response = await storage(key, "DELETE");
  await response.body?.cancel();
  if (!response.ok || await readObject(key)) throw new Error("Deletion unavailable");
}

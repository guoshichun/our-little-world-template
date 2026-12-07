import "server-only";
import sharp from "sharp";
import { attachmentTypes, type AttachmentMime } from "./limits";

export function attachmentName(raw: string, mime: AttachmentMime) {
  try {
    const name = decodeURIComponent(raw).normalize("NFC").trim();
    const extension = name.split(".").at(-1)?.toLowerCase();
    if (!name || name.length > 160 || name.startsWith(".") || /[\p{Cc}\p{Cf}\\/:*?"<>|]/u.test(name) ||
        !name.includes(".") || !(attachmentTypes[mime] as readonly string[]).includes(extension ?? "")) return null;
    return name;
  } catch { return null; }
}

export async function validAttachment(bytes: Uint8Array, mime: AttachmentMime) {
  if (!bytes.byteLength) return false;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "application/pdf") {
    return /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(buffer.subarray(0, 10).toString("latin1")) &&
      /startxref\s+\d+\s+%%EOF\s*$/.test(buffer.subarray(-1024).toString("latin1"));
  }
  const header = buffer.subarray(0, 12);
  if (mime === "image/jpeg" && !header.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return false;
  if (mime === "image/png" && !header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
  if (mime === "image/webp" && (header.subarray(0, 4).toString() !== "RIFF" || header.subarray(8, 12).toString() !== "WEBP")) return false;
  try {
    const pixelLimit = 12_000_000;
    const image = sharp(buffer, { limitInputPixels: pixelLimit, failOn: "warning" });
    const { width, height, pages, format } = await image.metadata();
    if (!width || !height || width * height > pixelLimit || (pages ?? 1) > 1 || format !== mime.slice(6)) return false;
    await image.raw().toBuffer();
    return true;
  } catch { return false; }
}

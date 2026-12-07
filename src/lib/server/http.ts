import "server-only";

export function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: {
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  } });
}

export async function boundedJson(request: Request, limit = 32768): Promise<unknown> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    throw new Error("INVALID_JSON");
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await boundedBytes(request, limit)));
}

export async function boundedBytes(source: Request | Response, limit: number) {
  if (!source.body) throw new Error("NO_BODY");
  if (Number(source.headers.get("content-length") ?? "0") > limit) throw new Error("TOO_LARGE");
  const reader = source.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => undefined);
        throw new Error("TOO_LARGE");
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

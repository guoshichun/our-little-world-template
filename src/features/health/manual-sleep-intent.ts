import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const integer = /^(?:0|-?[1-9][0-9]{0,29})$/;
const lowerTime = BigInt("-62135596800000000000");
const upperTime = BigInt("253402300800000000000");
const zero = BigInt(0);
const validityMs = 168 * 60 * 60 * 1000;
const maxTokenLength = 2048;
const measures = ["asleepNs", "remNs", "deepNs", "coreNs"] as const;
const keys = new Set(["operation", "entryId", "revision", "startNs", "endNs", ...measures]);

export type ManualSleepChange = {
  operation: "create" | "edit" | "delete";
  entryId: string | null;
  revision: number | null;
  startNs: string | null;
  endNs: string | null;
  asleepNs: string | null;
  remNs: string | null;
  deepNs: string | null;
  coreNs: string | null;
};

export type SleepScope = { accountId: string; profileId: string };
export type SleepIntent = SleepScope & {
  version: 2;
  requestId: string;
  issuedAt: string;
  change: ManualSleepChange;
};

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNanoseconds(value: unknown): value is string {
  return typeof value === "string" && integer.test(value);
}

export function parseSleepChange(value: unknown): ManualSleepChange | null {
  if (!isObject(value) || Object.keys(value).some(key => !keys.has(key))) return null;
  const { operation, entryId, revision, startNs, endNs } = value;
  if (operation !== "create" && operation !== "edit" && operation !== "delete") return null;
  if (operation === "create") {
    if (entryId != null || revision != null) return null;
  } else if (!isUuid(entryId) || typeof revision !== "number" ||
      !Number.isInteger(revision) || revision < 1 || revision > 2147483647) return null;

  const normalized: ManualSleepChange = {
    operation, entryId: operation === "create" ? null : entryId as string,
    revision: operation === "create" ? null : revision as number,
    startNs: null, endNs: null, asleepNs: null, remNs: null, deepNs: null, coreNs: null,
  };
  if (operation === "delete") {
    return startNs == null && endNs == null && measures.every(key => value[key] == null) ? normalized : null;
  }
  if (!isNanoseconds(startNs) || !isNanoseconds(endNs)) return null;
  const start = BigInt(startNs);
  const end = BigInt(endNs);
  if (start < lowerTime || end >= upperTime || start >= end) return null;
  normalized.startNs = startNs;
  normalized.endNs = endNs;
  for (const key of measures) {
    const measure = value[key];
    if (measure == null) continue;
    if (!isNanoseconds(measure) || BigInt(measure) < zero) return null;
    normalized[key] = measure;
  }
  const stages = [normalized.remNs, normalized.deepNs, normalized.coreNs];
  if (normalized.asleepNs === null) return stages.every(value => value === null) ? normalized : null;
  const asleep = BigInt(normalized.asleepNs);
  const stageTotal = stages.reduce((total, duration) => total + BigInt(duration ?? "0"), zero);
  return asleep <= end - start && stageTotal <= asleep ? normalized : null;
}

function signature(data: string, key: Buffer) {
  return createHmac("sha256", key).update("olw/manual-sleep/v2.").update(data).digest();
}

export function issueSleepIntent(scope: SleepScope, change: ManualSleepChange, key: Buffer, now = Date.now()) {
  const intent: SleepIntent = { version: 2, ...scope, requestId: randomUUID(), issuedAt: new Date(now).toISOString(), change };
  const data = Buffer.from(JSON.stringify(intent), "utf8").toString("base64url");
  return data + "." + signature(data, key).toString("base64url");
}

export function verifySleepIntent(token: unknown, scope: SleepScope, key: Buffer, now = Date.now()):
    { intent: SleepIntent } | { status: 400 | 403 | 410 } {
  if (typeof token !== "string" || token.length > maxTokenLength) return { status: 400 };
  const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!parts) return { status: 400 };
  const provided = Buffer.from(parts[2], "base64url");
  if (provided.toString("base64url") !== parts[2] || !timingSafeEqual(provided, signature(parts[1], key))) return { status: 400 };
  try {
    const data: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!isObject(data) || data.version !== 2 || !isUuid(data.requestId) || typeof data.issuedAt !== "string") return { status: 400 };
    if (data.accountId !== scope.accountId || data.profileId !== scope.profileId) return { status: 403 };
    const timestamp = Date.parse(data.issuedAt);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== data.issuedAt ||
        timestamp > now) return { status: 400 };
    if (now - timestamp >= validityMs) return { status: 410 };
    const change = parseSleepChange(data.change);
    if (!change) return { status: 400 };
    return { intent: { version: 2, ...scope, requestId: data.requestId, issuedAt: data.issuedAt, change } };
  } catch {
    return { status: 400 };
  }
}

import "server-only";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { createSupabaseServerClient, getAuthConfig } from "@/lib/server/auth";
import { accountAccess } from "@/lib/server/auth-session";
import type { Database } from "@/types/database";
import { formatClock, formatDuration, shiftDate } from "./sleep-model";
import { healthMode } from "./health-mode";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const timestampNs = /^-?(0|[1-9][0-9]{0,29})$/;
const durationNs = /^(0|[1-9][0-9]{0,29})$/;
const dateLimitNs = BigInt("8640000000000000000000");

export function isHealthProfilesEnabled(env = process.env) {
  return healthMode(env) !== "offline";
}

export type HealthProfile = Database["public"]["Functions"]["list_health_profiles"]["Returns"][number];
type SleepRow = Database["public"]["Functions"]["list_health_sleep_records"]["Returns"][number];
type HealthClient = NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
type SleepSummary = { id: string; wakeDate: string; timeRange: string; asleep: string; rem: string };
export type HealthSleepResult =
  | { status: "ready"; records: SleepSummary[] }
  | { status: "unauthorized" | "unavailable" | "not-configured" };
export type HealthProfilesResult =
  | { status: "ready"; profiles: HealthProfile[]; sleep?: { profileId: string; result: HealthSleepResult } }
  | { status: "unauthorized" | "unavailable" | "not-configured" };

function readDuration(value: string | null, span: bigint) {
  if (value === null) return null;
  if (typeof value !== "string" || !durationNs.test(value)) throw new Error("Invalid sleep duration");
  const duration = BigInt(value);
  if (duration > span) throw new Error("Sleep duration exceeds record window");
  return duration;
}

function summarizeSleep(row: SleepRow, profile: HealthProfile): SleepSummary {
  if (row.profile_id !== profile.profile_id || row.report_timezone !== profile.report_timezone
    || typeof row.id !== "string" || !uuid.test(row.id)
    || typeof row.start_ns !== "string" || !timestampNs.test(row.start_ns)
    || typeof row.end_ns !== "string" || !timestampNs.test(row.end_ns)) {
    throw new Error("Invalid sleep record scope or time");
  }
  const start = BigInt(row.start_ns);
  const end = BigInt(row.end_ns);
  if (start < -dateLimitNs || end > dateLimitNs || end <= start) throw new Error("Invalid sleep record window");

  const asleep = readDuration(row.asleep_ns, end - start);
  const rem = readDuration(row.rem_ns, end - start);
  const remStatus = row.rem_status;
  if ((remStatus === "missing" && rem !== null)
    || (remStatus === "complete" && rem === null)
    || (remStatus === "partial" && (rem === null || rem === BigInt(0)))
    || !["missing", "complete", "partial"].includes(remStatus)) {
    throw new Error("Invalid REM status");
  }
  const timezone = row.report_timezone;
  return {
    id: row.id,
    wakeDate: shiftDate(row.wake_date, 0),
    timeRange: `${formatClock(start, timezone)} – ${formatClock(end, timezone)}`,
    asleep: asleep === null ? "数据缺失" : formatDuration(asleep),
    rem: rem === null ? "数据缺失" : formatDuration(rem) + (remStatus === "partial" ? "（不完整）" : ""),
  };
}

async function loadSleepRecords(client: HealthClient, profile: HealthProfile): Promise<HealthSleepResult> {
  try {
    const result = await client.rpc("list_health_sleep_records", { p_profile_id: profile.profile_id })
      .abortSignal(AbortSignal.timeout(8000)).retry(false);
    if (result.error) {
      if (result.error.code === "PT403" || result.status === 401 || result.status === 403) {
        return { status: "unauthorized" };
      }
      if (result.error.code === "PGRST202") return { status: "not-configured" };
      return { status: "unavailable" };
    }
    if (!Array.isArray(result.data)) return { status: "unavailable" };
    return { status: "ready", records: result.data.map(row => summarizeSleep(row, profile)) };
  } catch {
    return { status: "unavailable" };
  }
}

export async function loadHealthProfiles(sleepProfileId?: string | string[]): Promise<HealthProfilesResult> {
  const config = getAuthConfig();
  // The deployed configuration and the Supabase client must refer to the same project.
  if (!config || healthMode({ ...process.env, OLH_SUPABASE_URL: config.url }) === "offline") {
    return { status: "unavailable" };
  }

  try {
    const client = await createSupabaseServerClient();
    if (!client) return { status: "unavailable" };
    const verified = await client.auth.getUser();
    if (verified.error) {
      const status = verified.error.status ?? 0;
      return { status: isAuthRetryableFetchError(verified.error) || status === 429 || status >= 500
        ? "unavailable" : "unauthorized" };
    }
    const user = verified.data.user;
    if (!user) return { status: "unauthorized" };
    const access = await accountAccess(client, user.id);
    if (access !== "allowed") return { status: access === "denied" ? "unauthorized" : "unavailable" };

    const result = await client.rpc("list_health_profiles")
      .abortSignal(AbortSignal.timeout(8000)).retry(false);
    if (result.error) {
      const code = result.error.code;
      if (code === "PT403" || result.status === 401 || result.status === 403) return { status: "unauthorized" };
      if (code === "PGRST202" || code === "42883") return { status: "not-configured" };
      return { status: "unavailable" };
    }
    if (!Array.isArray(result.data)) return { status: "unavailable" };

    const profiles = result.data.map(({ profile_id, slot, display_name, report_timezone }) =>
      ({ profile_id, slot, display_name, report_timezone }));
    if (typeof sleepProfileId === "string" && uuid.test(sleepProfileId)) {
      const profile = profiles.find(item => item.profile_id === sleepProfileId);
      if (profile) {
        const sleep = await loadSleepRecords(client, profile);
        return { status: "ready", profiles, sleep: { profileId: profile.profile_id, result: sleep } };
      }
    }
    return { status: "ready", profiles };
  } catch {
    return { status: "unavailable" };
  }
}

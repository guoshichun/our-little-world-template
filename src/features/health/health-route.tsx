import "server-only";
import { connection } from "next/server";
import { logout } from "@/features/auth/actions";
import { HealthProfilesView } from "./health-profiles-view";
import type { HealthView } from "./health-shell";
import { isHealthProfilesEnabled, loadHealthProfiles } from "./profile-service";
import { healthMode } from "./health-mode";
import { manualSleepConfig } from "./manual-sleep-config";

export type HealthSearchParams = Promise<{ profile?: string | string[] }>;

export async function HealthRoute({ view, searchParams }: { view: HealthView; searchParams: HealthSearchParams }) {
  // Read the actual mode and records for each request.
  await connection();
  const { profile } = await searchParams;
  const result = isHealthProfilesEnabled()
    ? await loadHealthProfiles(view === "overview" ? profile : undefined)
    : { status: "not-configured" as const };
  return <HealthProfilesView view={view} result={result} requestedId={profile}
    accountAction={<form action={logout}><button className="text-button" type="submit">退出登录</button></form>}
    manualSleep={healthMode() === "v2" && Boolean(manualSleepConfig())}/>;
}

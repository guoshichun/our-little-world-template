import "server-only";
import { localSupabaseOrigin } from "@/lib/server/deployment-target.mjs";

export function healthMode(env = process.env): "offline" | "legacy" | "v2" {
  if (!localSupabaseOrigin(env) || env.OLH_ACCOUNT_MODE === "independent") return "offline";
  const mode = env.OLH_HEALTH_MODE;
  if (mode === "legacy" || mode === "v2") return mode;
  return mode === undefined && env.NODE_ENV === "development" ? "legacy" : "offline";
}

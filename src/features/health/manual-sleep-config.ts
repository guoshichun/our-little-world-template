import "server-only";
import type { ClientConfig } from "pg";
import { authSiteOrigin, localSupabaseOrigin } from "@/lib/server/deployment-target.mjs";
import { healthMode } from "./health-mode";

const login = "olw_manual_sleep_web";

export function manualSleepConfig(env = process.env): { origin: string; key: Buffer; db: ClientConfig } | null {
  const key = env.OLH_SLEEP_INTENT_KEY;
  const api = localSupabaseOrigin(env);
  const origin = authSiteOrigin(env);
  if (!api || !origin || healthMode(env) !== "v2" || !key || !/^[a-f0-9]{64}$/i.test(key)) return null;
  try {
    const target = new URL(env.OLH_SLEEP_DB_URL ?? "");
    const port = Number(new URL(api).port) + 1;
    if (target.protocol !== "postgresql:" || target.username !== login || !target.password ||
        target.hostname !== "127.0.0.1" || Number(target.port) !== port ||
        target.pathname !== "/postgres" || target.search || target.hash) return null;
    return {
      origin,
      key: Buffer.from(key, "hex"),
      db: {
        host: "127.0.0.1", port, database: "postgres", user: login,
        password: decodeURIComponent(target.password),
        ssl: false,
        connectionTimeoutMillis: 3000,
        statement_timeout: 6000,
        idle_in_transaction_session_timeout: 6000,
      },
    };
  } catch {
    return null;
  }
}

import "server-only";
import { Client, type ClientConfig } from "pg";
import type { SleepIntent, SleepScope } from "./manual-sleep-intent";

const checkLogin = [
  "select exists(select 1 from pg_catalog.pg_roles r",
  "where r.rolname = session_user and r.rolname = $1",
  "and not (r.rolsuper or r.rolbypassrls or r.rolinherit or r.rolcreatedb or r.rolcreaterole or r.rolreplication)",
  "and (select count(*) from pg_catalog.pg_auth_members m where m.member = r.oid) = 1",
  "and exists(select 1 from pg_catalog.pg_auth_members m join pg_catalog.pg_roles parent on parent.oid = m.roleid",
  "where m.member = r.oid and not m.admin_option and parent.rolname = 'health_manual_sleep_api')) as valid",
].join(" ");

async function scopedQuery(config: ClientConfig, scope: SleepScope, readOnly: boolean, sql: string, parameters: unknown[]) {
  // A new connection per operation avoids leaking request scope into other callers.
  const client = new Client(config);
  let began = false;
  try {
    await client.connect();
    await client.query(readOnly ? "begin read only" : "begin isolation level read committed");
    began = true;
    const role = await client.query<{ valid: boolean }>(checkLogin, [config.user]);
    if (role.rows[0]?.valid !== true) throw new Error("Invalid manual sleep database login");
    await client.query("set local role health_manual_sleep_api");
    await client.query("set local lock_timeout = '1800ms'");
    await client.query("select pg_catalog.set_config('health.manual_sleep_account_id', $1, true), pg_catalog.set_config('health.manual_sleep_profile_id', $2, true)",
      [scope.accountId, scope.profileId]);
    const result = await client.query(sql, parameters);
    await client.query("commit");
    began = false;
    return result.rows[0] ?? null;
  } catch (error) {
    if (began) await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export function readManualSleep(config: ClientConfig, scope: SleepScope, entryId: string) {
  return scopedQuery(config, scope, true,
    "select * from health_private.get_manual_sleep_entry($1::uuid, $2::uuid)", [scope.profileId, entryId]);
}

export function writeManualSleep(config: ClientConfig, intent: SleepIntent) {
  const { change } = intent;
  return scopedQuery(config, intent, false,
    "select * from health_private.mutate_manual_sleep_entry($1::uuid, $2::uuid, $3::timestamptz, $4::text, $5::uuid, $6::integer, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric, $12::numeric)",
    [intent.profileId, intent.requestId, intent.issuedAt, change.operation, change.entryId, change.revision,
      change.startNs, change.endNs, change.asleepNs, change.remNs, change.deepNs, change.coreNs]);
}

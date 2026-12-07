import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Client } from "pg";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ns = /^-?(0|[1-9][0-9]{0,29})$/;
const duration = /^(0|[1-9][0-9]{0,29})$/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const totalFields = ["core", "deep", "rem", "awake", "unknown", "conflict", "unrecorded", "inBed", "asleep"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const object = value => value && typeof value === "object" && !Array.isArray(value);
const scope = row => `${row.account_user_id}/${row.profile_id}`;
const field = (value, pattern) => typeof value === "string" && pattern.test(value);
const sizeLimit = 64 * 1024 * 1024;

function safeConnection(env) {
  let url;
  try { url = new URL(env.OLH_SLEEP_IMPORT_DSN ?? ""); }
  catch { throw new Error("Isolated local import credentials are required"); }
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "39942" ||
      url.username !== "olh_stage31_import" || !url.password || url.pathname !== "/postgres" || url.search || url.hash) {
    throw new Error("Import target must be the scoped Stage 31 loopback database");
  }
  return url.href;
}

function indexed(items, role) {
  const result = new Map();
  for (const item of items) {
    if (!object(item) || !field(item.account_user_id, uuid) || !field(item.profile_id, uuid) || result.has(scope(item))) {
      throw new Error(`Invalid or duplicate ${role} scope`);
    }
    result.set(scope(item), item);
  }
  return result;
}

function validateRow(row, profiles, mapped) {
  if (!object(row) || !field(row.id, uuid) || !field(row.account_user_id, uuid) || !field(row.profile_id, uuid) ||
      !["legacy_model", "legacy_manual"].includes(row.kind)) return { failure: "invalid_source_identity" };
  const profile = profiles.get(scope(row));
  if (!profile) return { failure: "source_profile_missing" };
  if (profile.lifecycle_state !== "active") return { skip: "inactive_source_profile" };
  if (row.kind === "legacy_model") {
    if (typeof row.is_current !== "boolean" || !field(row.input_epoch, duration) || !field(profile.data_epoch, duration)) {
      return { failure: "invalid_model_epoch" };
    }
    if (!row.is_current || row.input_epoch !== profile.data_epoch || row.report_timezone !== profile.report_timezone) {
      return { skip: "historical_model_revision" };
    }
  } else if (row.deleted_at !== null) {
    return field(row.deleted_at, instant) ? { skip: "source_soft_deleted" } : { failure: "invalid_source_deletion" };
  }
  const map = mapped.get(scope(row));
  if (!map) return { failure: "destination_mapping_missing" };
  if (row.kind === "legacy_model") {
    if (!map.model_version) return { failure: "approved_model_version_missing" };
    if (row.model_version !== map.model_version) return { skip: "different_model_version" };
    if (typeof row.record_key !== "string" || row.record_key.length === 0 || row.record_key.length > 256 ||
        !field(row.computed_at, instant) || !object(row.totals_ns) || Object.keys(row.totals_ns).length !== totalFields.length ||
        !totalFields.every(name => row.totals_ns[name] === null || field(row.totals_ns[name], duration)) ||
        !["missing", "partial", "complete"].includes(row.rem_status) || !Array.isArray(row.quality_flags) ||
        row.quality_flags.length > 32 || !row.quality_flags.every(flag => typeof flag === "string" && flag.length <= 128)) {
      return { failure: "invalid_derived_record" };
    }
  } else if (!Number.isSafeInteger(row.revision) || row.revision < 1 ||
      !["asleep_ns", "rem_ns", "deep_ns", "core_ns"].every(key => row[key] === null || field(row[key], duration))) {
    return { failure: "invalid_manual_record" };
  }
  if (!field(row.start_ns, ns) || !field(row.end_ns, ns) || !field(row.wake_date, date) ||
      typeof row.report_timezone !== "string" || row.report_timezone.length > 64 ||
      !field(row.created_at, instant) || !field(row.updated_at, instant)) return { failure: "invalid_source_time" };
  return { owner: map.target_user_id };
}

async function readBounded(path) {
  const file = await stat(path);
  if (!file.isFile() || file.size > sizeLimit) throw new Error("Source or mapping file exceeds the local import budget");
  return readFile(path);
}

export async function importLegacySleep({ sourcePath, mappingPath, apply = false, env = process.env }) {
  const [sourceBytes, mappingBytes] = await Promise.all([readBounded(sourcePath), readBounded(mappingPath)]);
  let report, input, manifest;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes));
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(mappingBytes));
  } catch { throw new Error("Invalid JSON in source or mapping file"); }
  if (input?.format !== "olh-legacy-sleep-v1" || !Array.isArray(input.profiles) || !Array.isArray(input.rows) ||
      !Array.isArray(manifest?.profiles) || manifest.source_sha256 !== hash(sourceBytes)) {
    throw new Error("Source export format or approved SHA-256 mismatch");
  }
  const profiles = indexed(input.profiles, "source");
  const mapped = indexed(manifest.profiles, "mapping");
  const targets = new Set();
  for (const [key, item] of mapped) {
    if (!profiles.has(key) || !field(item.target_user_id, uuid) || targets.has(item.target_user_id) ||
        (item.model_version !== undefined && (typeof item.model_version !== "string" || !item.model_version.trim() || item.model_version.length > 128))) {
      throw new Error("Mappings must name an existing source scope and a distinct destination account");
    }
    targets.add(item.target_user_id);
  }
  report = { mode: apply ? "apply" : "dry_run", status: "NOT_COMMITTED", source_sha256: manifest.source_sha256,
    mapping_sha256: hash(mappingBytes), imported: 0, validated: 0, skipped: 0, failed: 0, events: [] };
  const database = new Client({ connectionString: safeConnection(env), statement_timeout: 8000,
    connectionTimeoutMillis: 3500, idle_in_transaction_session_timeout: 15000 });
  try {
    await database.connect();
    const { rows } = await database.query("select current_user as role, pg_has_role(current_user,'olh_sleep_importer','member') as authorized, current_database() as db");
    if (rows[0]?.role !== "olh_stage31_import" || !rows[0]?.authorized || rows[0]?.db !== "postgres") {
      throw new Error("Import role identity mismatch");
    }
    await database.query("begin");
    // Check the composite FK within each savepoint rather than only at final commit.
    await database.query("set constraints all immediate");
    for (const [index, row] of input.rows.entries()) {
      const result = validateRow(row, profiles, mapped);
      const item = { row: index + 1 };
      if (result.skip) {
        report.skipped++;
        report.events.push({ ...item, status: "SKIP", reason: result.skip });
      } else if (result.failure) {
        report.failed++;
        report.events.push({ ...item, status: "FAIL", reason: result.failure });
      } else {
        await database.query("savepoint sleep_row");
        try {
          const { rows } = await database.query("select olh_private.import_sleep($1,$2::jsonb) as result", [result.owner, JSON.stringify(row)]);
          if (rows[0].result === "already_imported") {
            report.skipped++;
            report.events.push({ ...item, status: "SKIP", reason: "already_imported" });
          } else {
            report.validated++;
            report.events.push({ ...item, status: "VALIDATED" });
          }
        } catch (error) {
          await database.query("rollback to savepoint sleep_row");
          report.failed++;
          report.events.push({ ...item, status: "FAIL", reason: field(error.code, /^[A-Z0-9]{5}$/) ? error.code : "database_rejected" });
        }
        await database.query("release savepoint sleep_row");
      }
    }
    if (apply && report.failed === 0) {
      await database.query("commit");
      report.imported = report.validated;
      report.status = "COMMITTED";
      for (const event of report.events) if (event.status === "VALIDATED") event.status = "IMPORTED";
    } else {
      await database.query("rollback");
      report.status = report.failed ? "ROLLED_BACK" : "DRY_RUN";
    }
    return report;
  } catch {
    await database.query("rollback").catch(() => {});
    throw new Error("Local database import did not complete");
  } finally {
    await database.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { source: { type: "string" }, mapping: { type: "string" }, apply: { type: "boolean" } } });
    if (!values.source || !values.mapping) throw new Error("Specify --source and --mapping. Writes require --apply.");
    const result = await importLegacySleep({ sourcePath: values.source, mappingPath: values.mapping, apply: values.apply });
    console.log(JSON.stringify(result, null, 2));
    if (result.failed) process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({ status: "BLOCKED", reason: error.code ? "Approved local files could not be read" : error.message }));
    process.exitCode = 1;
  }
}

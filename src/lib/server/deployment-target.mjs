import { X509Certificate } from "node:crypto";
import { assertNoRetiredIdentifier, identifierIsRetired } from "./retired-targets.mjs";

const projectRefPattern = /^[a-z0-9]{20}$/;
const publishableKey = /^sb_publishable_[A-Za-z0-9_-]{12,}$/;

function configuredProductionRef(env) {
  const ref = env.OLH_PRODUCTION_PROJECT_REF ?? "";
  return projectRefPattern.test(ref) ? ref : null;
}

const secretKey = /^sb_secret_[A-Za-z0-9_-]{20,}$/;
const connectionFields = [
  "OLH_SUPABASE_URL", "OLH_SUPABASE_PUBLISHABLE_KEY", "OLH_LOCAL_SUPABASE_URL",
  "OLH_AUTH_SITE_URL", "OLH_HEALTH_MODE", "OLH_SLEEP_DB_URL", "OLH_SLEEP_INTENT_KEY",
  "OLH_ACCOUNT_MODE",
  "OLH_ATTACHMENT_DB_URL", "OLH_ATTACHMENT_DB_CA", "OLH_ATTACHMENT_STORAGE_KEY", "OLH_ATTACHMENT_TICKET_KEY",
  "OLH_HOSTED_ENABLED", "OLH_VERCEL_PROJECT_ID",
];

function requireTarget(condition, message) {
  if (!condition) throw new Error("Our Little Health deployment: " + message);
}

function parseOrigin(value) {
  try {
    const url = new URL(value);
    return url.username || url.password || url.pathname !== "/" || url.search || url.hash ? null : url;
  } catch {
    return null;
  }
}

function loopback(url) {
  return url?.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port;
}

function supabaseRef(api) {
  return api?.protocol === "https:" && !api.port ? /^([a-z0-9]{20})\.supabase\.co$/.exec(api.hostname)?.[1] : null;
}

function hostedPlatform(env) {
  return env.VERCEL === "1" || !!env.VERCEL_ENV || env.NETLIFY === "true";
}

function platformName(env) {
  if (env.NETLIFY === "true" && env.CONTEXT === "production") return "production";
  if (env.NETLIFY === "true" && (env.CONTEXT === "deploy-preview" || env.CONTEXT === "branch-deploy")) return "preview";
  return env.VERCEL_ENV ?? "";
}

/** A caller's own hosted project, used from local development. Loopback pins stay on the local path. */
function ownCloudOrigin(env) {
  if (env.OLH_LOCAL_SUPABASE_URL || hostedPlatform(env)) return null;
  if ((env.OLH_DEPLOYMENT_TIER ?? "development") !== "development") return null;
  const api = parseOrigin(env.OLH_SUPABASE_URL);
  const ref = supabaseRef(api);
  if (!api || !ref || identifierIsRetired(ref)) return null;
  return api.origin;
}

function jwtRole(token) {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role ?? null;
  } catch {
    return null;
  }
}

function validCertificateAuthority(value) {
  try {
    const certificates = value?.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    return certificates && certificates.join("\n").replace(/\s/g, "") === value.replace(/\s/g, "") &&
      certificates.every(certificate => new X509Certificate(certificate).ca);
  } catch {
    return false;
  }
}

/** @param {NodeJS.ProcessEnv} env */
export function localSupabaseOrigin(env) {
  if (env.VERCEL === "1" || env.VERCEL_ENV || (env.OLH_DEPLOYMENT_TIER ?? "development") !== "development") return null;
  const api = parseOrigin(env.OLH_SUPABASE_URL);
  const pin = parseOrigin(env.OLH_LOCAL_SUPABASE_URL);
  return api && pin && loopback(api) && loopback(pin) && api.origin === pin.origin ? api.origin : null;
}

/** @param {NodeJS.ProcessEnv} env */
export function authSiteOrigin(env) {
  const site = parseOrigin(env.OLH_AUTH_SITE_URL);
  if (site && loopback(site) && !env.VERCEL_ENV && env.VERCEL !== "1" &&
      (env.OLH_DEPLOYMENT_TIER ?? "development") === "development") return site.origin;
  const hostedProduction = env.OLH_DEPLOYMENT_TIER === "production" && (
    env.VERCEL_ENV === "production" || (env.NETLIFY === "true" && env.CONTEXT === "production"));
  if (site?.protocol === "https:" && !site.port && hostedProduction &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(site.hostname) &&
      !/^(?:\d+\.|localhost(?:\.|$))/i.test(site.hostname)) return site.origin;
  return null;
}

/** @param {NodeJS.ProcessEnv} env */
function hostedProjectReady(env, api, site, productionRef) {
  if (env.OLH_HOSTED_ENABLED !== "1" || env.OLH_ACCOUNT_MODE !== "independent" || !productionRef || !api || !site) return false;
  if (supabaseRef(api) !== productionRef || identifierIsRetired(productionRef) || site === api.origin) return false;
  if (!publishableKey.test(env.OLH_SUPABASE_PUBLISHABLE_KEY ?? "")) return false;
  if (env.OLH_LOCAL_SUPABASE_URL || env.OLH_HEALTH_MODE || env.OLH_SLEEP_DB_URL || env.OLH_SLEEP_INTENT_KEY) return false;
  const vercel = env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
    /^prj_[A-Za-z0-9]+$/.test(env.OLH_VERCEL_PROJECT_ID ?? "") &&
    env.OLH_VERCEL_PROJECT_ID === env.VERCEL_PROJECT_ID &&
    env.VERCEL_PROJECT_PRODUCTION_URL === new URL(site).hostname;
  const netlify = env.NETLIFY === "true" && env.CONTEXT === "production" && env.URL === site;
  return vercel || netlify;
}

export function authSupabaseOrigin(env) {
  const local = localSupabaseOrigin(env);
  if (local) return local;
  const own = ownCloudOrigin(env);
  if (own) {
    const key = env.OLH_SUPABASE_PUBLISHABLE_KEY ?? "";
    if (!(publishableKey.test(key) || jwtRole(key) === "anon")) return null;
    if (env.OLH_ACCOUNT_MODE === "independent" && !authSiteOrigin(env)) return null;
    return own;
  }
  const api = parseOrigin(env.OLH_SUPABASE_URL);
  const site = authSiteOrigin(env);
  const productionRef = configuredProductionRef(env);
  if (!hostedProjectReady(env, api, site, productionRef)) return null;
  return api.origin;
}

/** @param {NodeJS.ProcessEnv} env */
export function attachmentTarget(env) {
  const api = authSupabaseOrigin(env);
  const site = authSiteOrigin(env);
  const storageKey = env.OLH_ATTACHMENT_STORAGE_KEY ?? "";
  const ticketKey = env.OLH_ATTACHMENT_TICKET_KEY ?? "";
  let db;
  try { db = new URL(env.OLH_ATTACHMENT_DB_URL ?? ""); } catch { return null; }
  if (!api || !site || env.OLH_ACCOUNT_MODE !== "independent" || env.OLH_HEALTH_MODE ||
      db.protocol !== "postgresql:" || !db.password || db.pathname !== "/postgres" || db.search || db.hash ||
      !/^[0-9a-f]{64}$/i.test(ticketKey)) return null;
  if (localSupabaseOrigin(env)) {
    if (db.hostname !== "127.0.0.1" || db.username !== "olh_stage30_web" ||
        Number(db.port) !== Number(new URL(api).port) + 1 || env.OLH_ATTACHMENT_DB_CA ||
        !(secretKey.test(storageKey) || jwtRole(storageKey) === "service_role")) return null;
    return { api, site, dbUrl: db.href, ticketKey };
  }
  const ca = env.OLH_ATTACHMENT_DB_CA?.trim();
  const productionRef = configuredProductionRef(env);
  if (!productionRef || db.username !== `olh_stage30_web.${productionRef}` || db.port !== "5432" ||
      !/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.hostname) ||
      !ca?.startsWith("-----BEGIN CERTIFICATE-----") || !ca.endsWith("-----END CERTIFICATE-----") ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || !secretKey.test(storageKey)) return null;
  return { api, site, dbUrl: db.href, ticketKey, ssl: { ca, rejectUnauthorized: true } };
}

/**
 * Validates configuration without making network requests or printing values.
 * @param {NodeJS.ProcessEnv} env
 * @param {{url: string | undefined, key: string | undefined, site?: string, projectId?: string}} [built]
 */
export function assertDeploymentTarget(env, built) {
  assertNoRetiredIdentifier(env);
  const url = env.OLH_SUPABASE_URL ?? "";
  const key = env.OLH_SUPABASE_PUBLISHABLE_KEY ?? "";
  const platform = platformName(env);
  const hosted = hostedPlatform(env);
  const tier = env.OLH_DEPLOYMENT_TIER ?? (hosted ? "" : "development");
  requireTarget(!Object.entries(env).some(([name,value]) => value &&
    (/^OLW_|^NEXT_PUBLIC_SUPABASE_/.test(name) || (name.startsWith("NEXT_PUBLIC_") &&
      (/^NEXT_PUBLIC_OLH_|SERVICE_ROLE|SECRET|PASSWORD|DATABASE_URL|INTENT_KEY/i.test(name) ||
       /^(?:sb_secret_|postgres(?:ql)?:\/\/)/i.test(value) || jwtRole(value) === "service_role")))),
  "legacy site settings and browser credentials are prohibited.");
  if (built) {
    requireTarget((built.url ?? "") === url && (built.key ?? "") === key, "runtime Supabase configuration differs from the build.");
  }
  const api = parseOrigin(url);
  const ref = supabaseRef(api);

  if (tier === "preview" && platform === "preview") {
    requireTarget(connectionFields.every(name => !env[name]) && !env.OLH_PRODUCTION_PROJECT_REF, "preview must have no database or Auth connection.");
    return;
  }
  if (tier === "production" && platform === "production") {
    const productionRef = configuredProductionRef(env);
    requireTarget(productionRef && ref === productionRef, "the configured production project ref must match the Supabase URL.");
    requireTarget(publishableKey.test(key), "use a Supabase publishable key.");
    requireTarget(authSiteOrigin(env) && authSiteOrigin(env) !== api?.origin, "production Auth requires a separate HTTPS site origin.");
    requireTarget(env.OLH_HOSTED_ENABLED === "1", "hosted data and Auth are disabled until the independent schema and hosting are approved.");
    requireTarget(authSupabaseOrigin(env), "production requires the pinned independent Vercel project, canonical Auth domain and account mode.");
    if (built) {
      requireTarget(built.site === env.OLH_AUTH_SITE_URL && (env.VERCEL !== "1" || built.projectId === env.OLH_VERCEL_PROJECT_ID),
        "runtime Vercel or Auth identity differs from the build.");
    }
    if (env.OLH_ATTACHMENT_DB_URL || env.OLH_ATTACHMENT_DB_CA || env.OLH_ATTACHMENT_STORAGE_KEY || env.OLH_ATTACHMENT_TICKET_KEY) {
      const attachments = attachmentTarget(env);
      requireTarget(attachments?.ssl && validCertificateAuthority(attachments.ssl.ca),
        "production attachments require a scoped session-pooler role, verified TLS and all server credentials.");
    }
    return;
  }
  const own = ownCloudOrigin(env);
  if (own) {
    requireTarget(publishableKey.test(key) || jwtRole(key) === "anon", "use a publishable key or a loopback anon JWT.");
    requireTarget(!env.OLH_AUTH_SITE_URL || authSiteOrigin(env), "local Auth requires a loopback site origin.");
    requireTarget(!env.OLH_ACCOUNT_MODE || env.OLH_ACCOUNT_MODE === "independent", "the account mode is invalid.");
    if (env.OLH_ACCOUNT_MODE === "independent") {
      requireTarget(authSiteOrigin(env) && !env.OLH_HEALTH_MODE && !env.OLH_SLEEP_DB_URL && !env.OLH_SLEEP_INTENT_KEY,
        "the independent account database cannot be combined with a legacy sleep database.");
    }
    return;
  }
  requireTarget(tier === "development" && !hosted && !env.OLH_PRODUCTION_PROJECT_REF &&
    !env.OLH_HOSTED_ENABLED && !env.OLH_VERCEL_PROJECT_ID,
    "deployment tier and hosting scope do not agree.");
  if (connectionFields.every(name => !env[name])) return;
  requireTarget(localSupabaseOrigin(env), "development requires an explicitly pinned loopback Supabase origin.");
  requireTarget(publishableKey.test(key) || jwtRole(key) === "anon", "use a publishable key or a loopback anon JWT.");
  requireTarget(!env.OLH_AUTH_SITE_URL || authSiteOrigin(env), "local Auth requires a loopback site origin.");
  requireTarget(["legacy", "v2"].includes(env.OLH_HEALTH_MODE ?? "legacy"), "the local health mode is invalid.");
  requireTarget(!env.OLH_ACCOUNT_MODE || env.OLH_ACCOUNT_MODE === "independent", "the account mode is invalid.");
  if (env.OLH_ACCOUNT_MODE === "independent") {
    requireTarget(authSiteOrigin(env) && !env.OLH_HEALTH_MODE && !env.OLH_SLEEP_DB_URL && !env.OLH_SLEEP_INTENT_KEY,
      "the independent account database cannot be combined with a legacy sleep database.");
  }
  if (env.OLH_ATTACHMENT_DB_URL || env.OLH_ATTACHMENT_DB_CA || env.OLH_ATTACHMENT_STORAGE_KEY || env.OLH_ATTACHMENT_TICKET_KEY) {
    requireTarget(attachmentTarget(env), "attachments require the independent loopback API, scoped SQL role and all server credentials.");
  }
  if (env.OLH_HEALTH_MODE === "v2") {
    const site = authSiteOrigin(env);
    let db;
    try { db = new URL(env.OLH_SLEEP_DB_URL ?? ""); } catch { /* Rejected below. */ }
    requireTarget(site && db?.protocol === "postgresql:" && db.username === "olw_manual_sleep_web" &&
      db.password && db.hostname === "127.0.0.1" && db.pathname === "/postgres" && !db.search && !db.hash &&
      Number(db.port) === Number(api?.port) + 1, "local V2 requires its dedicated database role and endpoints.");
    requireTarget(/^[0-9a-f]{64}$/i.test(env.OLH_SLEEP_INTENT_KEY ?? ""), "local V2 requires a valid server-side intent key.");
  }
}

const blocked = [
  "OLH_SUPABASE_URL", "OLH_LOCAL_SUPABASE_URL", "OLH_SUPABASE_PUBLISHABLE_KEY", "OLH_AUTH_SITE_URL",
  "OLH_PRODUCTION_PROJECT_REF", "OLH_HOSTED_ENABLED", "OLH_VERCEL_PROJECT_ID",
  "OLH_ATTACHMENT_DB_URL", "OLH_ATTACHMENT_DB_CA", "OLH_ATTACHMENT_STORAGE_KEY", "OLH_ATTACHMENT_TICKET_KEY",
  "OLH_SLEEP_DB_URL", "OLH_SLEEP_INTENT_KEY", "OLH_SLEEP_IMPORT_DSN", "OLH_HEALTH_MODE",
];

/** @param {NodeJS.ProcessEnv} env */
export function demoProblems(env) {
  if (env.OLH_DEMO !== "1") return [];
  const problems = [];
  if (env.VERCEL === "1" || env.VERCEL_ENV) problems.push("demo cannot run on a hosted platform.");
  if ((env.OLH_DEPLOYMENT_TIER ?? "development") !== "development") problems.push("demo is development-only.");
  if (blocked.some(name => env[name])) problems.push("demo refuses every database, Auth, and storage setting.");
  for (const [name, value] of Object.entries(env)) {
    if (!value) continue;
    if (/supabase\.co|pooler\.supabase\.com/i.test(value)) problems.push("demo refuses a Supabase host.");
    if ((name.startsWith("OLH_") || name.startsWith("NEXT_PUBLIC_")) && /https?:\/\//i.test(value)) {
      problems.push("demo refuses remote URLs.");
    }
  }
  return problems;
}

/** @param {NodeJS.ProcessEnv} env */
export function demoMode(env) {
  return env.OLH_DEMO === "1" && demoProblems(env).length === 0;
}

/** @param {NodeJS.ProcessEnv} env */
export function assertDemoIsolation(env) {
  const problems = demoProblems(env);
  if (problems.length) throw new Error("Our Little Health demo: " + problems[0]);
}

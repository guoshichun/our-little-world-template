import { assertDemoIsolation } from "./lib/server/demo-mode.mjs";
import { assertDeploymentTarget } from "./lib/server/deployment-target.mjs";

export function register() {
  assertDemoIsolation(process.env);
  assertDeploymentTarget(process.env, {
    url: process.env.OLH_BUILT_SUPABASE_URL,
    key: process.env.OLH_BUILT_SUPABASE_PUBLISHABLE_KEY,
    site: process.env.OLH_BUILT_AUTH_SITE_URL,
    projectId: process.env.OLH_BUILT_VERCEL_PROJECT_ID,
  });
}

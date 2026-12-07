import type { NextConfig } from "next";
import { readdirSync } from "node:fs";
import { assertDemoIsolation } from "./src/lib/server/demo-mode.mjs";
import { assertDeploymentTarget } from "./src/lib/server/deployment-target.mjs";

assertDemoIsolation(process.env);
assertDeploymentTarget(process.env);
if ((process.env.VERCEL === "1" || process.env.VERCEL_ENV) &&
    readdirSync(process.cwd()).some(name => /^\.env(?:\.|$)/.test(name) && name !== ".env.example")) {
  throw new Error("Supabase deployment target: dotenv files are prohibited in hosted builds.");
}

const nextConfig: NextConfig = {
  env: {
    OLH_BUILT_SUPABASE_URL: process.env.OLH_SUPABASE_URL ?? "",
    OLH_BUILT_SUPABASE_PUBLISHABLE_KEY: process.env.OLH_SUPABASE_PUBLISHABLE_KEY ?? "",
    OLH_BUILT_AUTH_SITE_URL: process.env.OLH_AUTH_SITE_URL ?? "",
    OLH_BUILT_VERCEL_PROJECT_ID: process.env.OLH_VERCEL_PROJECT_ID ?? "",
  },
  allowedDevOrigins: ["127.0.0.1"],
  poweredByHeader: false,
  async redirects() {
    return [
      { source: "/health/settings", destination: "/profile", permanent: false },
      { source: "/health", destination: "/", permanent: false },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
    ] }];
  },
  experimental: {
    // Keep the Windows Webpack fallback in-process when its build worker cannot start.
    webpackBuildWorker: process.platform === "win32" ? false : undefined,
  },
};

export default nextConfig;

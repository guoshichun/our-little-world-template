import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "stage34-playwright.spec.mjs",
  outputDir: "../../stage34-playwright-results",
  timeout: 120_000,
  workers: 1,
  reporter: "list",
  projects: [
    { name: "chrome", use: { browserName: "chromium", channel: "chrome" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});

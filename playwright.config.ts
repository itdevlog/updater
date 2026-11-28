import { defineConfig } from "@playwright/test";

import { E2E_BASE_URL } from "./tests/e2e/env";

/**
 * The global setup owns the isolated stack (mock SSH, fresh SQLite, keys, and
 * the production Next.js server), so the app is guaranteed to boot only after
 * the temporary database and keys exist. See tests/e2e/global-setup.ts.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: process.env.CI !== undefined,
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  reporter:
    process.env.CI === undefined ? "list" : [["github"], ["list"], ["html", { open: "never" }]],
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL: E2E_BASE_URL,
    browserName: "chromium",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [{ name: "chromium" }],
});

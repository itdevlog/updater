import path from "node:path";

/**
 * Shared E2E constants. This module must stay dependency-free: it is imported
 * by the Playwright config, the global setup and every worker process.
 */
export const E2E_PORT = 3100;
export const E2E_BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

export const MOCK_CONTROL_PORT = 2299;
export const MOCK_CONTROL_URL = `http://127.0.0.1:${MOCK_CONTROL_PORT}`;
export const MOCK_STABLE_PORT = 2301;
export const MOCK_ROTATING_PORT = 2302;

export const E2E_ADMIN_PASSWORD = "e2e-admin-password-12345";
export const E2E_SESSION_SECRET = "e2e-session-secret-0123456789abcdef";

export const RUNTIME_DIR = path.resolve(process.cwd(), "test-results", "e2e-runtime");
export const E2E_DATABASE_PATH = path.join(RUNTIME_DIR, "updater.db");
export const E2E_KEYS_DIR = path.join(RUNTIME_DIR, "keys");
export const E2E_KEY_FILE = "id_ed25519";
export const E2E_MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
export const E2E_APP_LOG = path.join(RUNTIME_DIR, "app.log");

/** Stable ids for seeded fixtures. Tests may rely on these across files. */
export const SEEDED = {
  liveServerId: "srv-live",
  rotatingServerId: "srv-mismatch",
  interruptedJobId: "job-seed-running",
  batchId: "batch-demo",
  services: {
    git: "svc-live-git",
    badBuild: "svc-live-badbuild",
    slowApply: "svc-slow-apply",
    systemd: "svc-live-systemd",
    container: "svc-live-container",
    missing: "svc-live-missing",
    disabled: "svc-live-disabled",
    ignored: "svc-live-ignored",
    compose: "svc-live-compose",
    bulkGit: "svc-bulk-git",
    bulkSystemd: "svc-bulk-systemd",
    bulkContainer: "svc-bulk-container",
    bulkMissing: "svc-bulk-missing",
    bulkDisabled: "svc-bulk-disabled",
  },
} as const;

export function e2eAppEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(E2E_PORT),
    HOSTNAME: "127.0.0.1",
    DATABASE_PATH: E2E_DATABASE_PATH,
    KEYS_DIR: E2E_KEYS_DIR,
    MIGRATIONS_DIR: E2E_MIGRATIONS_DIR,
    ADMIN_PASSWORD: E2E_ADMIN_PASSWORD,
    SESSION_SECRET: E2E_SESSION_SECRET,
    COOKIE_SECURE: "false",
    // E2E sets this only so each synthetic browser context can use a unique
    // X-Forwarded-For value and stay outside another test's rate-limit bucket.
    TRUST_PROXY: "true",
    TZ: "UTC",
    LOG_LEVEL: "silent",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

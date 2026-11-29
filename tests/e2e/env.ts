import path from "node:path";

/**
 * Deterministic paths and credentials shared by the Playwright global setup and
 * the test workers. Keeping them in one module avoids the worker/runtime drift
 * that happens when global setup mutates `process.env`.
 */
export const E2E_ROOT = path.join(process.cwd(), ".e2e");
export const E2E_DATA_DIR = path.join(E2E_ROOT, "data");
export const E2E_DB_PATH = path.join(E2E_DATA_DIR, "updater.db");
export const E2E_KEYS_DIR = path.join(E2E_ROOT, "keys");
export const E2E_SSH_INFO_PATH = path.join(E2E_ROOT, "ssh.json");
export const E2E_APP_LOG_PATH = path.join(E2E_ROOT, "app.log");

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3120);
export const E2E_BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${E2E_PORT}`;

export const E2E_ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "e2e-admin-password";
export const E2E_SESSION_SECRET =
  process.env.E2E_SESSION_SECRET ?? "e2e-session-secret-that-is-long-enough-1234567890";

export interface E2eSshInfo {
  port: number;
  fingerprint: string;
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { loadEnv } from "@/lib/config/env";
import { getDb, type Database } from "@/lib/db";
import { resetRuntimeForTests, startRuntime } from "@/lib/runtime";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");

let dataDir: string;
let db: Database;

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-health-api-"));
  const keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = "s".repeat(32);
  process.env.DATABASE_PATH = path.join(dataDir, "updater.db");
  process.env.KEYS_DIR = keysDir;
  process.env.MIGRATIONS_DIR = MIGRATIONS_DIR;

  db = getDb();
});

afterAll(() => {
  resetRuntimeForTests();
  try {
    db.$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("runtime health", () => {
  it("returns 503 until the runtime database is initialized", async () => {
    resetRuntimeForTests();

    const response = healthRoute();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "error" });
  });

  it("returns 200 once the runtime is ready and preserves the 503 mapping on failure", async () => {
    const runtime = await startRuntime({
      db,
      env: loadEnv(),
      worker: {
        settings: { globalConcurrency: 1 },
        run: async () => undefined,
      },
    });

    try {
      const response = healthRoute();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "ok" });
    } finally {
      await runtime.stop();
      resetRuntimeForTests();
    }

    expect(healthRoute().status).toBe(503);
  });
});

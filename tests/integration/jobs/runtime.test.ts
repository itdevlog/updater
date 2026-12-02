import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDb, MIGRATIONS_DIR } from "../../helpers/db";
import { loadEnv } from "@/lib/config/env";
import type { Database } from "@/lib/db";
import { claimNextJob, enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { getRuntime, resetRuntimeForTests, startRuntime } from "@/lib/runtime";

const NOW = 1_700_000_200_000;

function env() {
  return loadEnv({
    ADMIN_PASSWORD: "admin-password-123",
    SESSION_SECRET: "s".repeat(32),
    DATABASE_PATH: path.join(process.cwd(), ".runtime-unused.db"),
    KEYS_DIR: path.join(process.cwd(), ".runtime-unused-keys"),
    MIGRATIONS_DIR,
  });
}

describe("runtime", () => {
  const databases: Database[] = [];
  const stops: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const stop of stops.splice(0)) {
      await stop();
    }
    resetRuntimeForTests();
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  it("recovers running jobs as interrupted before the worker starts", async () => {
    const db = createTestDb();
    databases.push(db);
    const target = createServer(db, {
      name: "runtime-server",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "d".repeat(43),
    });
    const job = enqueueJob(db, { kind: "scan", serverId: target.id }).job;
    expect(claimNextJob(db, { activeServers: new Set(), now: NOW - 1 })?.id).toBe(job.id);
    expect(getJob(db, job.id)?.status).toBe("running");

    const runtime = await startRuntime({
      db,
      env: env(),
      worker: {
        settings: { globalConcurrency: 1 },
        run: async () => undefined,
        now: () => NOW,
      },
    });
    stops.push(() => runtime.stop());

    expect(getRuntime()).toBe(runtime);
    expect(getJob(db, job.id)).toMatchObject({ status: "interrupted", finishedAt: NOW });
    expect(runtime.worker).toBeDefined();
  });

  it("reuses one runtime singleton when startRuntime is called twice", async () => {
    const db = createTestDb();
    databases.push(db);

    const first = await startRuntime({
      db,
      env: env(),
      worker: { settings: { globalConcurrency: 1 }, run: async () => undefined, now: () => NOW },
    });
    const second = await startRuntime({
      db,
      env: env(),
      worker: { settings: { globalConcurrency: 1 }, run: async () => undefined, now: () => NOW },
    });
    stops.push(() => first.stop());

    expect(second).toBe(first);
    expect(getRuntime()).toBe(first);
  });
});

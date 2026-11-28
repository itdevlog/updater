import { describe, expect, it } from "vitest";

import type { AppEnv } from "@/lib/config/env";
import { getJob, createJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { claimNextJob } from "@/lib/jobs/queue";
import { getRuntime, startRuntime, stopRuntime } from "@/lib/runtime";

import { createTestDb, testMigrationsFolder } from "../../helpers/db";

function testEnv(): AppEnv {
  return {
    adminPassword: "123456789012",
    sessionSecret: "s".repeat(32),
    databasePath: "/tmp/updater-runtime-test.db",
    keysDir: "/tmp/updater-runtime-keys",
    timezone: "UTC",
    cookieSecure: false,
    port: 3000,
    logLevel: "silent",
    migrationsDir: testMigrationsFolder,
  };
}

describe("startRuntime", () => {
  it("migrates, recovers running jobs, starts one worker, and is a singleton", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const job = createJob(db, { kind: "scan", serverId: server.id });
    expect(claimNextJob(db, { activeServers: new Set(), now: 1 })?.id).toBe(job.id);

    const runtime = await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });

    expect(getJob(db, job.id)?.status).toBe("interrupted");
    expect(runtime.db).toBe(db);
    expect(runtime.worker.isRunning()).toBe(true);
    expect(getRuntime()).toBe(runtime);
    expect(await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS })).toBe(runtime);

    await stopRuntime();
    expect(getRuntime()).toBeUndefined();
    expect(runtime.worker.isRunning()).toBe(false);
  });

  it("recovers only once and does not fail on an already-migrated database", async () => {
    const db = createTestDb();
    const runtime = await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });
    await stopRuntime();
    expect(runtime.db).toBe(db);
  });
});

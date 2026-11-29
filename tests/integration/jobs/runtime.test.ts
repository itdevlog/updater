import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import type { AppEnv } from "@/lib/config/env";
import { jobs } from "@/lib/db/schema";
import { createJob, getJob } from "@/lib/db/repositories/jobs";
import { appendJobLog, getJobLogText } from "@/lib/db/repositories/logs";
import { createServer, setServerCheckTimes } from "@/lib/db/repositories/servers";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { claimNextJob } from "@/lib/jobs/queue";
import { getRuntime, startRuntime, stopRuntime } from "@/lib/runtime";

import { createTestDb, testMigrationsFolder } from "../../helpers/db";

const DAY_MS = 24 * 60 * 60 * 1000;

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

afterEach(async () => {
  await stopRuntime();
});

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
    // The scheduler must not enqueue a check that would try to reach the
    // network in this test.
    setServerCheckTimes(db, server.id, { lastCheckAt: Date.now() });
    const job = createJob(db, { kind: "scan", serverId: server.id });
    expect(claimNextJob(db, { activeServers: new Set(), now: 1 })?.id).toBe(job.id);

    const runtime = await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });

    expect(getJob(db, job.id)?.status).toBe("interrupted");
    expect(runtime.db).toBe(db);
    expect(runtime.worker.isRunning()).toBe(true);
    expect(runtime.scheduler.isRunning()).toBe(true);
    expect(runtime.retention.isRunning()).toBe(true);
    expect(getRuntime()).toBe(runtime);
    expect(await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS })).toBe(runtime);

    await stopRuntime();
    await stopRuntime();
    expect(getRuntime()).toBeUndefined();
    expect(runtime.worker.isRunning()).toBe(false);
    expect(runtime.scheduler.isRunning()).toBe(false);
    expect(runtime.retention.isRunning()).toBe(false);
  });

  it("recovers only once and does not fail on an already-migrated database", async () => {
    const db = createTestDb();
    const runtime = await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });
    await stopRuntime();
    expect(runtime.db).toBe(db);
  });

  it("waits for an in-flight boot before stopping so no loops survive", async () => {
    const db = createTestDb();
    const starting = startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });
    // Call stop before boot's promise callbacks have published the runtime.
    const stopping = stopRuntime();

    const runtime = await starting;
    await stopping;

    expect(getRuntime()).toBeUndefined();
    expect(runtime.worker.isRunning()).toBe(false);
    expect(runtime.scheduler.isRunning()).toBe(false);
    expect(runtime.retention.isRunning()).toBe(false);

    // A subsequent start after the stop still creates a fresh, running runtime.
    const restarted = await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });
    expect(restarted).not.toBe(runtime);
    expect(restarted.worker.isRunning()).toBe(true);
    expect(restarted.scheduler.isRunning()).toBe(true);
    expect(restarted.retention.isRunning()).toBe(true);
  });

  it("runs retention at startup", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "vps-old",
      host: "192.0.2.20",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    setServerCheckTimes(db, server.id, { lastCheckAt: Date.now() });
    const oldJob = createJob(db, { kind: "scan", serverId: server.id });
    db.update(jobs)
      .set({ createdAt: Date.now() - 100 * DAY_MS })
      .where(eq(jobs.id, oldJob.id))
      .run();
    appendJobLog(db, oldJob.id, {
      stream: "stdout",
      chunk: "expired",
      createdAt: Date.now() - 100 * DAY_MS,
    });

    const runtime = await startRuntime({ db, env: testEnv(), settings: DEFAULT_SETTINGS });
    try {
      expect(getJob(db, oldJob.id)).toBeUndefined();
      expect(getJobLogText(db, oldJob.id)).toBe("");
      expect(runtime.retention.isRunning()).toBe(true);
    } finally {
      await stopRuntime();
    }
  });
});

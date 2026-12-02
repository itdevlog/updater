import path from "node:path";
import { nanoid } from "nanoid";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDb, MIGRATIONS_DIR } from "../helpers/db";
import { loadEnv } from "@/lib/config/env";
import type { Database } from "@/lib/db";
import { listJobs, enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { serviceChecks } from "@/lib/db/schema";
import { getRuntime, resetRuntimeForTests, startRuntime } from "@/lib/runtime";

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function env() {
  return loadEnv({
    ADMIN_PASSWORD: "admin-password-123",
    SESSION_SECRET: "s".repeat(32),
    DATABASE_PATH: path.join(process.cwd(), ".runtime-unused.db"),
    KEYS_DIR: path.join(process.cwd(), ".runtime-unused-keys"),
    MIGRATIONS_DIR,
  });
}

describe("runtime scheduler and retention bootstrap", () => {
  const databases: Database[] = [];

  afterEach(async () => {
    resetRuntimeForTests();
    vi.useRealTimers();
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  it("stops the worker and background timers when a subsystem fails to start", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const db = createTestDb();
    databases.push(db);
    const target = createServer(db, {
      name: "runtime-failed-bootstrap-server",
      host: "192.0.2.40",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "f".repeat(43),
    });
    let processed = 0;

    await expect(
      startRuntime({
        db,
        env: env(),
        worker: {
          settings: { globalConcurrency: 1 },
          run: async () => {
            processed += 1;
          },
          now: () => NOW,
        },
        scheduler: { intervalMs: 0, now: () => NOW },
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });

    expect(getRuntime()).toBeUndefined();

    const job = enqueueJob(db, { kind: "scan", serverId: target.id }).job;
    vi.advanceTimersByTime(2 * DAY);
    await Promise.resolve();

    expect(processed).toBe(0);
    expect(getJob(db, job.id)?.status).toBe("queued");
  });

  it("starts scheduler and retention once and stops their timers without leaks", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const db = createTestDb();
    databases.push(db);

    const target = createServer(db, {
      name: "runtime-scheduler-server",
      host: "192.0.2.30",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "c".repeat(43),
    });
    const { service } = upsertDiscoveredService(
      db,
      target.id,
      {
        type: "compose",
        name: "runtime-demo",
        identifier: "runtime-demo",
        path: "/srv/runtime-demo",
        config: {
          projectName: "runtime-demo",
          configFiles: ["/srv/runtime-demo/compose.yml"],
          workdir: "/srv/runtime-demo",
          buildServices: ["api"],
        },
      },
      NOW - 100 * DAY,
    );
    db.insert(serviceChecks)
      .values({
        id: nanoid(),
        serviceId: service.id,
        checkedAt: NOW - 100 * DAY,
        status: "ok",
        details: "{}",
      })
      .run();

    const runtime = await startRuntime({
      db,
      env: env(),
      worker: {
        settings: { globalConcurrency: 1 },
        run: async () => undefined,
        now: () => NOW,
      },
      scheduler: { intervalMs: 60_000, now: () => NOW },
      retention: { intervalMs: DAY, now: () => NOW },
    });
    const stop = runtime.stop;

    expect(getRuntime()).toBe(runtime);
    expect(db.select().from(serviceChecks).all()).toEqual([]);

    const startedJobs = listJobs(db).rows;
    expect(startedJobs).toHaveLength(1);
    expect(startedJobs[0]).toMatchObject({
      serverId: target.id,
      kind: "check",
      createdBy: "scheduler",
    });

    await stop();
    expect(getRuntime()).toBeUndefined();

    const second = createServer(db, {
      name: "runtime-second-server",
      host: "192.0.2.31",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "e".repeat(43),
    });
    vi.advanceTimersByTime(10 * DAY);
    await Promise.resolve();

    const jobsAfterStop = listJobs(db).rows;
    expect(jobsAfterStop).toHaveLength(1);
    expect(jobsAfterStop.some((job) => job.serverId === second.id)).toBe(false);
    expect(listJobs(db).rows[0]?.createdAt).toBe(startedJobs[0]?.createdAt);
  });
});

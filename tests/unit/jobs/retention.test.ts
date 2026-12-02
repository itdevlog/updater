import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/lib/db";
import { cancelQueuedJob, enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { appendJobLog } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { jobLogs, jobs, serviceChecks } from "@/lib/db/schema";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/domain/settings";
import { RETENTION_INTERVAL_MS, runRetention, startRetention } from "@/lib/jobs/retention";
import { createTestDb } from "../../helpers/db";

const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const settings: Settings = { ...DEFAULT_SETTINGS };

function createFixture(database: Database): { serverId: string; serviceId: string } {
  const server = createServer(database, {
    name: "retention-server",
    host: "192.0.2.20",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:" + "b".repeat(43),
  });
  const { service } = upsertDiscoveredService(
    database,
    server.id,
    {
      type: "compose",
      name: "demo",
      identifier: "demo",
      path: "/srv/demo",
      config: {
        projectName: "demo",
        configFiles: ["/srv/demo/compose.yml"],
        workdir: "/srv/demo",
        buildServices: ["api"],
      },
    },
    NOW,
  );

  return { serverId: server.id, serviceId: service.id };
}

function insertChecks(
  database: Database,
  serviceId: string,
  count: number,
  checkedAt: number,
): void {
  database.transaction((tx) => {
    for (let index = 0; index < count; index += 1) {
      tx.insert(serviceChecks)
        .values({
          id: nanoid(),
          serviceId,
          checkedAt,
          status: "ok",
          currentVersion: "1.0.0",
          availableVersion: "1.1.0",
          details: "{}",
        })
        .run();
    }
  });
}

describe("retention", () => {
  const databases: Database[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function db(): Database {
    const database = createTestDb();
    databases.push(database);
    return database;
  }

  it("deletes expired logs, terminal jobs, and checks independently", () => {
    const database = db();
    const { serverId, serviceId } = createFixture(database);
    const job = enqueueJob(database, { kind: "scan", serverId }).job;
    expect(cancelQueuedJob(database, job.id, NOW)).toBe(true);
    database.update(jobs).set({ createdAt: NOW }).where(eq(jobs.id, job.id)).run();
    appendJobLog(database, job.id, { stream: "stdout", chunk: "old log", createdAt: NOW });
    insertChecks(database, serviceId, 1, NOW);

    const retention = runRetention(database, NOW + 100 * DAY, settings);

    expect(retention).toEqual({ logs: 1, jobs: 1, checks: 1 });
    expect(database.select().from(jobs).all()).toEqual([]);
    expect(database.select().from(jobLogs).all()).toEqual([]);
    expect(database.select().from(serviceChecks).all()).toEqual([]);
  });

  it("never deletes active jobs or their logs", () => {
    const database = db();
    const { serverId } = createFixture(database);
    const active = enqueueJob(database, { kind: "scan", serverId }).job;
    database.update(jobs).set({ createdAt: NOW }).where(eq(jobs.id, active.id)).run();
    appendJobLog(database, active.id, { stream: "stdout", chunk: "active log", createdAt: NOW });

    const retention = runRetention(database, NOW + 100 * DAY, settings);

    expect(retention).toEqual({ logs: 0, jobs: 0, checks: 0 });
    expect(getJob(database, active.id)).toBeDefined();
    expect(database.select().from(jobLogs).where(eq(jobLogs.jobId, active.id)).all()).toHaveLength(
      1,
    );
  });

  it("uses separate retention windows for logs, jobs, and checks", () => {
    const database = db();
    const { serverId, serviceId } = createFixture(database);
    const job = enqueueJob(database, { kind: "scan", serverId }).job;
    cancelQueuedJob(database, job.id, NOW);
    database.update(jobs).set({ createdAt: NOW }).where(eq(jobs.id, job.id)).run();
    appendJobLog(database, job.id, { stream: "stdout", chunk: "log", createdAt: NOW });
    insertChecks(database, serviceId, 1, NOW);

    const onlyLogRetention = {
      ...settings,
      jobLogRetentionDays: 1,
      jobRetentionDays: 90,
      checkRetentionDays: 90,
    };
    expect(runRetention(database, NOW + 2 * DAY, onlyLogRetention)).toEqual({
      logs: 1,
      jobs: 0,
      checks: 0,
    });

    expect(runRetention(database, NOW + 100 * DAY, settings)).toEqual({
      logs: 0,
      jobs: 1,
      checks: 1,
    });
  });

  it("deletes at most 500 rows per DELETE and 10 batches per run", () => {
    const database = db();
    const { serviceId } = createFixture(database);
    insertChecks(database, serviceId, 6001, NOW);

    expect(runRetention(database, NOW + 100 * DAY, settings)).toEqual({
      logs: 0,
      jobs: 0,
      checks: 5000,
    });
    expect(database.select().from(serviceChecks).all()).toHaveLength(1001);

    expect(runRetention(database, NOW + 100 * DAY, settings)).toEqual({
      logs: 0,
      jobs: 0,
      checks: 1001,
    });
    expect(database.select().from(serviceChecks).all()).toEqual([]);
  });

  it("keeps its timer alive after a failed run and recovers on the next day", () => {
    vi.useFakeTimers();
    const database = db();
    const { serviceId } = createFixture(database);
    insertChecks(database, serviceId, 1, NOW - 100 * DAY);
    let settingsCalls = 0;
    const flakySettings = (): Settings => {
      settingsCalls += 1;
      if (settingsCalls === 1) {
        throw new Error("temporary settings failure");
      }
      return settings;
    };

    const stop = startRetention({
      db: database,
      settings: flakySettings,
      now: () => NOW,
      intervalMs: RETENTION_INTERVAL_MS,
    });

    expect(database.select().from(serviceChecks).all()).toHaveLength(1);

    vi.advanceTimersByTime(RETENTION_INTERVAL_MS);
    expect(database.select().from(serviceChecks).all()).toEqual([]);

    vi.advanceTimersByTime(10 * RETENTION_INTERVAL_MS);
    stop();
  });

  it("starts retention immediately and repeats every 24 hours until stopped", () => {
    vi.useFakeTimers();
    const database = db();
    const { serviceId } = createFixture(database);
    let now = NOW;
    insertChecks(database, serviceId, 1, NOW - 100 * DAY);

    const stop = startRetention({
      db: database,
      settings,
      now: () => now,
      intervalMs: RETENTION_INTERVAL_MS,
    });

    expect(RETENTION_INTERVAL_MS).toBe(24 * HOUR);
    expect(database.select().from(serviceChecks).all()).toEqual([]);

    insertChecks(database, serviceId, 1, NOW - 100 * DAY);
    now += RETENTION_INTERVAL_MS;
    vi.advanceTimersByTime(RETENTION_INTERVAL_MS);
    expect(database.select().from(serviceChecks).all()).toEqual([]);

    stop();
    insertChecks(database, serviceId, 1, NOW - 100 * DAY);
    now += RETENTION_INTERVAL_MS;
    vi.advanceTimersByTime(RETENTION_INTERVAL_MS);
    expect(database.select().from(serviceChecks).all()).toHaveLength(1);
  });
});

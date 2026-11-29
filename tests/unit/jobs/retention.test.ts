import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { jobs } from "@/lib/db/schema";
import { insertServiceCheck, listServiceChecks } from "@/lib/db/repositories/checks";
import { createJob } from "@/lib/db/repositories/jobs";
import { appendJobLog, getJobLogText } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import type { CheckResult } from "@/lib/domain/types";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import {
  DAY_MS,
  RETENTION_INTERVAL_MS,
  RetentionRunner,
  runRetention,
  startRetention,
} from "@/lib/jobs/retention";

import { createTestDb } from "../../helpers/db";

const NOW = 1_700_000_000_000;
const settings = {
  ...DEFAULT_SETTINGS,
  jobLogRetentionDays: 30,
  jobRetentionDays: 90,
  checkRetentionDays: 90,
};

const checkResult: CheckResult = {
  status: "ok",
  currentVersion: "1.0.0",
  availableVersion: "1.0.1",
  updateAvailable: true,
  details: {},
};

function createJobAt(db: ReturnType<typeof createTestDb>, serverId: string, createdAt: number) {
  const job = createJob(db, { kind: "check", serverId });
  db.update(jobs).set({ createdAt }).where(eq(jobs.id, job.id)).run();
  return job;
}

function createServiceAt(db: ReturnType<typeof createTestDb>, serverId: string, createdAt: number) {
  return upsertDiscoveredService(
    db,
    serverId,
    {
      type: "systemd",
      name: "demo.service",
      identifier: "demo.service",
      path: null,
      config: { unit: "demo.service", repoPath: null, updateCommand: null },
    },
    createdAt,
  ).service;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("runRetention", () => {
  it("removes expired logs, jobs, and checks and returns their counts", () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const service = createServiceAt(db, server.id, NOW - 10 * DAY_MS);

    const oldJob = createJobAt(db, server.id, NOW - 100 * DAY_MS);
    const recentJob = createJobAt(db, server.id, NOW - 10 * DAY_MS);
    appendJobLog(db, oldJob.id, { stream: "stdout", chunk: "old", createdAt: NOW - 100 * DAY_MS });
    appendJobLog(db, recentJob.id, {
      stream: "stdout",
      chunk: "recent",
      createdAt: NOW - 10 * DAY_MS,
    });

    insertServiceCheck(db, service.id, checkResult, NOW - 100 * DAY_MS);
    insertServiceCheck(db, service.id, checkResult, NOW - 10 * DAY_MS);

    expect(runRetention(db, NOW, settings)).toEqual({ logs: 1, jobs: 1, checks: 1 });

    expect(
      db
        .select()
        .from(jobs)
        .all()
        .map((row) => row.id),
    ).toEqual([recentJob.id]);
    expect(getJobLogText(db, oldJob.id)).toBe("");
    expect(getJobLogText(db, recentJob.id)).toContain("recent");
    expect(listServiceChecks(db, service.id)).toHaveLength(1);
  });

  it("keeps rows exactly on the cutoff and deletes rows one millisecond older", () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const service = createServiceAt(db, server.id, NOW - 200 * DAY_MS);

    const logCutoff = NOW - settings.jobLogRetentionDays * DAY_MS;
    const jobCutoff = NOW - settings.jobRetentionDays * DAY_MS;
    const checkCutoff = NOW - settings.checkRetentionDays * DAY_MS;

    const boundaryJob = createJobAt(db, server.id, jobCutoff);
    const oldJob = createJobAt(db, server.id, jobCutoff - 1);
    appendJobLog(db, boundaryJob.id, { stream: "stdout", chunk: "keep", createdAt: logCutoff });
    appendJobLog(db, boundaryJob.id, {
      stream: "stdout",
      chunk: "drop",
      createdAt: logCutoff - 1,
    });

    insertServiceCheck(db, service.id, checkResult, checkCutoff);
    insertServiceCheck(db, service.id, checkResult, checkCutoff - 1);

    expect(runRetention(db, NOW, settings)).toEqual({ logs: 1, jobs: 1, checks: 1 });

    expect(getJobLogText(db, boundaryJob.id)).toContain("keep");
    expect(getJobLogText(db, boundaryJob.id)).not.toContain("drop");
    expect(
      db
        .select()
        .from(jobs)
        .all()
        .map((row) => row.id),
    ).toEqual([boundaryJob.id]);
    expect(
      db
        .select()
        .from(jobs)
        .all()
        .map((row) => row.id),
    ).not.toContain(oldJob.id);
    expect(listServiceChecks(db, service.id)).toHaveLength(1);
  });
});

describe("RetentionRunner", () => {
  it("runs immediately, repeats every 24 hours, and stops idempotently", () => {
    vi.useFakeTimers();
    const db = createTestDb();
    const server = createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const runner = new RetentionRunner({
      db,
      settings,
      now: () => NOW,
      intervalMs: RETENTION_INTERVAL_MS,
    });

    const firstOldJob = createJobAt(db, server.id, NOW - 100 * DAY_MS);
    runner.start();
    expect(db.select().from(jobs).all()).toEqual([]);
    expect(runner.isRunning()).toBe(true);

    const secondOldJob = createJobAt(db, server.id, NOW - 100 * DAY_MS);
    vi.advanceTimersByTime(RETENTION_INTERVAL_MS);
    expect(db.select().from(jobs).all()).toEqual([]);
    expect(firstOldJob.id).not.toBe(secondOldJob.id);

    runner.stop();
    runner.stop();
    expect(runner.isRunning()).toBe(false);

    createJobAt(db, server.id, NOW - 100 * DAY_MS);
    vi.advanceTimersByTime(RETENTION_INTERVAL_MS * 2);
    expect(db.select().from(jobs).all()).toHaveLength(1);
  });

  it("startRetention returns an idempotent stop function", () => {
    vi.useFakeTimers();
    const db = createTestDb();
    const stop = startRetention({
      db,
      settings,
      now: () => NOW,
      intervalMs: RETENTION_INTERVAL_MS,
    });

    stop();
    stop();
    expect(() => vi.advanceTimersByTime(RETENTION_INTERVAL_MS)).not.toThrow();
  });

  it("reports retention failures instead of throwing from the timer", () => {
    const db = createTestDb();
    const errors: unknown[] = [];
    const runner = new RetentionRunner({
      db,
      settings: () => {
        throw new Error("settings unavailable");
      },
      now: () => NOW,
      onError: (error) => errors.push(error),
    });

    expect(() => runner.runNow()).not.toThrow();
    expect(errors).toHaveLength(1);
  });
});

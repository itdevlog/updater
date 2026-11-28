import { afterEach, describe, expect, it, vi } from "vitest";

import { createJob, listJobs } from "@/lib/db/repositories/jobs";
import {
  createServer,
  setServerCheckTimes,
  updateServerDiscovery,
} from "@/lib/db/repositories/servers";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import {
  JobScheduler,
  SCHEDULER_TICK_MS,
  computeDueServers,
  schedulerJitter,
  startScheduler,
} from "@/lib/jobs/scheduler";
import { cancelQueuedJob } from "@/lib/jobs/queue";

import { createTestDb } from "../../helpers/db";

const HOUR = 60 * 60 * 1000;
const NOW = 1_700_000_000_000;
const settings = { ...DEFAULT_SETTINGS, checkIntervalHours: 6 };

function createServerFor(db: ReturnType<typeof createTestDb>, index = 0, aptAvailable = false) {
  const server = createServer(db, {
    name: `server-${index}`,
    host: `198.51.100.${index + 1}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
  updateServerDiscovery(db, server.id, { aptAvailable });
  return server;
}

function due(serverId: string, kind: "check" | "apt_check") {
  return { serverId, kind };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("computeDueServers", () => {
  it("schedules a check for a server that has never been checked", () => {
    const db = createTestDb();
    const server = createServerFor(db, 0, false);

    expect(computeDueServers(db, NOW, settings)).toEqual([due(server.id, "check")]);
  });

  it("adds apt_check only when apt is available", () => {
    const db = createTestDb();
    const server = createServerFor(db, 0, true);

    expect(computeDueServers(db, NOW, settings)).toEqual([
      due(server.id, "check"),
      due(server.id, "apt_check"),
    ]);
  });

  it("returns nothing immediately after both check timestamps were stamped", () => {
    const db = createTestDb();
    const server = createServerFor(db, 0, true);
    setServerCheckTimes(db, server.id, { lastCheckAt: NOW, lastAptCheckAt: NOW });

    expect(computeDueServers(db, NOW, settings)).toEqual([]);
    expect(computeDueServers(db, NOW + HOUR, settings)).toEqual([]);
  });

  it("uses deterministic per-server jitter and fires exactly at the jittered boundary", () => {
    const db = createTestDb();
    const server = createServerFor(db, 0, false);
    const intervalMs = settings.checkIntervalHours * HOUR;
    const jitter = schedulerJitter(server.id, intervalMs);

    expect(jitter).toBeGreaterThanOrEqual(0);
    expect(jitter).toBeLessThan(intervalMs);
    expect(schedulerJitter(server.id, intervalMs)).toBe(jitter);

    setServerCheckTimes(db, server.id, { lastCheckAt: NOW });

    expect(computeDueServers(db, NOW + intervalMs + jitter - 1, settings)).toEqual([]);
    expect(computeDueServers(db, NOW + intervalMs + jitter, settings)).toEqual([
      due(server.id, "check"),
    ]);
  });

  it("skips a kind that already has an active job for the same server", () => {
    const db = createTestDb();
    const server = createServerFor(db, 0, true);
    const check = createJob(db, { kind: "check", serverId: server.id, createdBy: "scheduler" });

    // Only the same kind is suppressed; apt_check is still due.
    expect(computeDueServers(db, NOW, settings)).toEqual([due(server.id, "apt_check")]);

    cancelQueuedJob(db, check.id, NOW);
    expect(computeDueServers(db, NOW, settings)).toEqual([
      due(server.id, "check"),
      due(server.id, "apt_check"),
    ]);

    const apt = createJob(db, { kind: "apt_check", serverId: server.id, createdBy: "scheduler" });
    expect(computeDueServers(db, NOW, settings)).toEqual([due(server.id, "check")]);

    cancelQueuedJob(db, apt.id, NOW);
  });

  it("does not let an active job of one kind hide another server", () => {
    const db = createTestDb();
    const first = createServerFor(db, 0, false);
    const second = createServerFor(db, 1, false);
    createJob(db, { kind: "check", serverId: first.id, createdBy: "scheduler" });

    expect(computeDueServers(db, NOW, settings)).toEqual([due(second.id, "check")]);
  });
});

describe("JobScheduler", () => {
  it("creates only scheduler check jobs and does not duplicate active ones", () => {
    const db = createTestDb();
    const server = createServerFor(db, 0, true);
    const scheduler = new JobScheduler({ db, settings, now: () => NOW });

    expect(scheduler.tick()).toEqual([due(server.id, "check"), due(server.id, "apt_check")]);

    const rows = listJobs(db).rows;
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.kind).sort()).toEqual(["apt_check", "check"]);
    expect(rows.every((row) => row.createdBy === "scheduler")).toBe(true);
    expect(scheduler.tick()).toEqual([]);
    expect(listJobs(db).total).toBe(2);
  });

  it("ticks on an interval and stops idempotently", () => {
    vi.useFakeTimers();
    const db = createTestDb();
    createServerFor(db, 0, false);
    const now = () => NOW;

    const stop = startScheduler({
      db,
      settings,
      now,
      intervalMs: SCHEDULER_TICK_MS,
    });

    const first = listJobs(db).rows;
    expect(first).toHaveLength(1);
    expect(first[0]?.kind).toBe("check");
    cancelQueuedJob(db, first[0]!.id, NOW);

    vi.advanceTimersByTime(SCHEDULER_TICK_MS);
    expect(listJobs(db).total).toBe(2);

    stop();
    stop();
    vi.advanceTimersByTime(SCHEDULER_TICK_MS * 3);
    expect(listJobs(db).total).toBe(2);
  });

  it("reports settings resolution failures and keeps running", () => {
    const db = createTestDb();
    createServerFor(db, 0, false);
    createServerFor(db, 1, false);
    const errors: unknown[] = [];
    const onError = (error: unknown) => errors.push(error);

    // Force an invalid settings source to exercise the guarded tick path.
    const broken = new JobScheduler({
      db,
      settings: () => {
        throw new Error("settings unavailable");
      },
      now: () => NOW,
      onError,
    });
    expect(broken.tick()).toEqual([]);
    expect(errors).toHaveLength(1);

    const scheduler = new JobScheduler({ db, settings, now: () => NOW, onError });
    expect(scheduler.tick()).toHaveLength(2);
  });
});

import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/lib/db";
import { createLogger, resetLoggerForTests, setLogger } from "@/lib/logger";
import { listJobs } from "@/lib/db/repositories/jobs";
import {
  createServer,
  setServerCheckTimes,
  updateServer,
  updateServerDiscovery,
} from "@/lib/db/repositories/servers";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/domain/settings";
import {
  RETRY_DELAY_MS,
  computeDueServers,
  schedulerJitterMs,
  startScheduler,
} from "@/lib/jobs/scheduler";
import { createTestDb } from "../../helpers/db";

const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;
const CHECK_INTERVAL = 6 * HOUR;
const MAX_JITTER = Math.floor(CHECK_INTERVAL * 0.1);

const settings: Settings = { ...DEFAULT_SETTINGS, checkIntervalHours: 6 };

function makeServer(db: Database, name = "scheduler-server", aptAvailable = false): string {
  const server = createServer(db, {
    name,
    host: `${name}.example.test`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:" + "a".repeat(43),
  });
  updateServerDiscovery(db, server.id, { aptAvailable });

  return server.id;
}

describe("scheduler", () => {
  const databases: Database[] = [];

  afterEach(() => {
    vi.useRealTimers();
    resetLoggerForTests();
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function db(): Database {
    const database = createTestDb();
    databases.push(database);
    return database;
  }

  it("only enqueues read-only checks created by the scheduler without tick spam", () => {
    vi.useFakeTimers();
    const database = db();
    const serverId = makeServer(database);
    let now = NOW;

    const stop = startScheduler({
      db: database,
      settings,
      now: () => now,
      intervalMs: 60_000,
    });

    const afterStart = listJobs(database).rows;
    expect(afterStart).toHaveLength(1);
    expect(afterStart[0]).toMatchObject({
      kind: "check",
      serverId,
      createdBy: "scheduler",
    });

    for (let tick = 0; tick < 10; tick += 1) {
      now += 60_000;
      vi.advanceTimersByTime(60_000);
    }

    expect(listJobs(database).rows).toHaveLength(1);

    const secondServerId = makeServer(database, "scheduler-server-2");
    stop();
    now += 10 * 60_000;
    vi.advanceTimersByTime(10 * 60_000);

    const rows = listJobs(database).rows;
    expect(rows).toHaveLength(1);
    expect(rows.some((row) => row.serverId === secondServerId)).toBe(false);
    expect(rows.every((row) => row.kind === "check" || row.kind === "apt_check")).toBe(true);
  });

  it("keeps ticking after a failed tick and recovers without duplicate jobs", () => {
    vi.useFakeTimers();
    const database = db();
    makeServer(database);
    let settingsCalls = 0;
    const flakySettings = (): Settings => {
      settingsCalls += 1;
      if (settingsCalls === 1) {
        throw new Error("temporary settings failure");
      }
      return settings;
    };

    const stop = startScheduler({
      db: database,
      settings: flakySettings,
      now: () => NOW,
      intervalMs: 60_000,
    });

    expect(listJobs(database).rows).toEqual([]);

    vi.advanceTimersByTime(60_000);
    const rows = listJobs(database).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "check", createdBy: "scheduler" });

    vi.advanceTimersByTime(10 * 60_000);
    expect(listJobs(database).rows).toHaveLength(1);

    stop();
  });

  it("reports a failed pass to the process logger without stopping the timer", () => {
    vi.useFakeTimers();
    const database = db();
    makeServer(database);
    const output: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output.push(String(chunk));
        callback();
      },
    });
    setLogger(createLogger("error", stream));

    const stop = startScheduler({
      db: database,
      settings: () => {
        throw new Error("settings unavailable");
      },
      now: () => NOW,
      intervalMs: 60_000,
    });

    const line = JSON.parse(output.join("")) as Record<string, unknown>;
    expect(line.event).toBe("scheduler.tick_failed");
    expect(String(line.error)).toContain("settings unavailable");

    stop();
  });

  it("is due immediately for a server that has never been checked", () => {
    const database = db();
    const serverId = makeServer(database);

    expect(computeDueServers(database, NOW, settings)).toEqual([{ serverId, kind: "check" }]);
  });

  it("waits for the full interval plus deterministic jitter after a successful attempt", () => {
    const database = db();
    const serverId = makeServer(database);
    setServerCheckTimes(database, serverId, {
      lastCheckAt: NOW,
      lastSuccessfulCheckAt: NOW,
    });

    expect(computeDueServers(database, NOW, settings)).toEqual([]);

    const jitter = schedulerJitterMs(serverId, "check", CHECK_INTERVAL);
    expect(jitter).toBeGreaterThanOrEqual(0);
    expect(jitter).toBeLessThanOrEqual(MAX_JITTER);
    expect(schedulerJitterMs(serverId, "check", CHECK_INTERVAL)).toBe(jitter);

    const dueAt = NOW + CHECK_INTERVAL + jitter;
    expect(computeDueServers(database, dueAt - 1, settings)).toEqual([]);
    expect(computeDueServers(database, dueAt, settings)).toEqual([{ serverId, kind: "check" }]);
  });

  it("retries a failed attempt after 15 minutes instead of an hour or a full interval", () => {
    const database = db();
    const serverId = makeServer(database);
    setServerCheckTimes(database, serverId, {
      lastCheckAt: NOW,
      lastSuccessfulCheckAt: null,
    });

    expect(RETRY_DELAY_MS).toBe(15 * 60 * 1000);
    expect(computeDueServers(database, NOW + 60_000, settings)).toEqual([]);
    expect(computeDueServers(database, NOW + RETRY_DELAY_MS - 1, settings)).toEqual([]);
    expect(computeDueServers(database, NOW + RETRY_DELAY_MS, settings)).toEqual([
      { serverId, kind: "check" },
    ]);
    expect(computeDueServers(database, NOW + CHECK_INTERVAL, settings)).toEqual([
      { serverId, kind: "check" },
    ]);
  });

  it("retries a failure newer than the last success in 15 minutes even by 1 ms or 4999 ms", () => {
    const database = db();
    const serverId = makeServer(database);

    for (const delta of [1, 4_999]) {
      setServerCheckTimes(database, serverId, {
        lastCheckAt: NOW + delta,
        lastSuccessfulCheckAt: NOW,
      });

      const dueAt = NOW + delta + RETRY_DELAY_MS;
      expect(computeDueServers(database, dueAt - 1, settings)).toEqual([]);
      expect(computeDueServers(database, dueAt, settings)).toEqual([{ serverId, kind: "check" }]);
      expect(computeDueServers(database, NOW + CHECK_INTERVAL, settings)).toEqual([
        { serverId, kind: "check" },
      ]);
    }
  });

  it("uses the normal interval for a completed attempt with only unknown results", () => {
    const database = db();
    const serverId = makeServer(database);
    setServerCheckTimes(database, serverId, {
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastCheckErrorAt: null,
      lastSuccessfulCheckAt: null,
    });

    const jitter = schedulerJitterMs(serverId, "check", CHECK_INTERVAL);
    expect(computeDueServers(database, NOW + RETRY_DELAY_MS, settings)).toEqual([]);
    expect(computeDueServers(database, NOW + CHECK_INTERVAL + jitter - 1, settings)).toEqual([]);
    expect(computeDueServers(database, NOW + CHECK_INTERVAL + jitter, settings)).toEqual([
      { serverId, kind: "check" },
    ]);
  });

  it("still retries a completed attempt that recorded an error outcome", () => {
    const database = db();
    const serverId = makeServer(database);
    setServerCheckTimes(database, serverId, {
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastCheckErrorAt: NOW,
      lastSuccessfulCheckAt: null,
    });

    expect(computeDueServers(database, NOW + RETRY_DELAY_MS - 1, settings)).toEqual([]);
    expect(computeDueServers(database, NOW + RETRY_DELAY_MS, settings)).toEqual([
      { serverId, kind: "check" },
    ]);
  });

  it("uses the normal interval for a completed apt attempt without a snapshot error", () => {
    const database = db();
    const serverId = makeServer(database, "apt-unknown", true);
    setServerCheckTimes(database, serverId, {
      lastCheckAt: NOW,
      lastCheckCompletedAt: NOW,
      lastSuccessfulCheckAt: NOW,
      lastAptCheckAt: NOW,
      lastAptCompletedAt: NOW,
      lastAptErrorAt: null,
    });

    const jitter = schedulerJitterMs(serverId, "apt_check", CHECK_INTERVAL);
    expect(
      computeDueServers(database, NOW + CHECK_INTERVAL + jitter - 1, settings).filter(
        (entry) => entry.kind === "apt_check",
      ),
    ).toEqual([]);
    expect(
      computeDueServers(database, NOW + CHECK_INTERVAL + jitter, settings).filter(
        (entry) => entry.kind === "apt_check",
      ),
    ).toEqual([{ serverId, kind: "apt_check" }]);
  });

  it("lets a manual successful attempt advance the next scheduled check", () => {
    const database = db();
    const serverId = makeServer(database);
    const manualAt = NOW + 2 * HOUR;

    setServerCheckTimes(database, serverId, {
      lastCheckAt: manualAt,
      lastSuccessfulCheckAt: manualAt,
    });

    const jitter = schedulerJitterMs(serverId, "check", CHECK_INTERVAL);
    expect(computeDueServers(database, manualAt + CHECK_INTERVAL + jitter - 1, settings)).toEqual(
      [],
    );
    expect(computeDueServers(database, manualAt + CHECK_INTERVAL + jitter, settings)).toEqual([
      { serverId, kind: "check" },
    ]);
  });

  it("schedules apt checks only for apt-capable servers and uses packagesCheckedAt for success", () => {
    const database = db();
    const aptServerId = makeServer(database, "apt-server", true);
    const noAptServerId = makeServer(database, "no-apt-server", false);

    expect(computeDueServers(database, NOW, settings)).toEqual([
      { serverId: aptServerId, kind: "check" },
      { serverId: aptServerId, kind: "apt_check" },
      { serverId: noAptServerId, kind: "check" },
    ]);

    setServerCheckTimes(database, aptServerId, {
      lastCheckAt: NOW,
      lastSuccessfulCheckAt: NOW,
      lastAptCheckAt: NOW,
    });
    setServerCheckTimes(database, noAptServerId, {
      lastCheckAt: NOW,
      lastSuccessfulCheckAt: NOW,
    });

    expect(computeDueServers(database, NOW + 60_000, settings)).toEqual([]);
    expect(computeDueServers(database, NOW + RETRY_DELAY_MS, settings)).toEqual([
      { serverId: aptServerId, kind: "apt_check" },
    ]);

    setServerCheckTimes(database, aptServerId, {
      lastAptCheckAt: NOW,
    });
    updateServer(database, aptServerId, { packagesCheckedAt: NOW });
    const jitter = schedulerJitterMs(aptServerId, "apt_check", CHECK_INTERVAL);
    const dueAt = NOW + CHECK_INTERVAL + jitter;

    expect(
      computeDueServers(database, dueAt - 1, settings).filter((due) => due.kind === "apt_check"),
    ).toEqual([]);
    expect(
      computeDueServers(database, dueAt, settings).filter((due) => due.kind === "apt_check"),
    ).toEqual([{ serverId: aptServerId, kind: "apt_check" }]);
  });

  it("applies a deterministic jitter bounded by 10% of the configured interval", () => {
    const ids = ["jitter-a", "jitter-b", "jitter-c"];
    const values: number[] = [];

    for (const serverId of ids) {
      for (const kind of ["check", "apt_check"] as const) {
        const jitter = schedulerJitterMs(serverId, kind, CHECK_INTERVAL);
        expect(jitter).toBeGreaterThanOrEqual(0);
        expect(jitter).toBeLessThanOrEqual(MAX_JITTER);
        expect(schedulerJitterMs(serverId, kind, CHECK_INTERVAL)).toBe(jitter);
        values.push(jitter);
      }
    }

    expect(new Set(values).size).toBeGreaterThan(1);
    expect(schedulerJitterMs("jitter-a", "check", CHECK_INTERVAL)).toBe(191_367);
    expect(schedulerJitterMs("jitter-b", "apt_check", CHECK_INTERVAL)).toBe(509_326);
  });
});

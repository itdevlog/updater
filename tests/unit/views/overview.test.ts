import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { createServer } from "@/lib/db/repositories/servers";
import {
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { ServiceCandidate } from "@/lib/domain/service";
import { getOverviewData } from "@/lib/views/overview";
import { createTestDb } from "../../helpers/db";

const NOW = 10_000;
const CONFIRMED = `SHA256:${"a".repeat(43)}`;

const gitCandidate = (name: string, repoPath: string): ServiceCandidate => ({
  type: "git",
  name,
  identifier: repoPath,
  path: repoPath,
  config: {
    repoPath,
    branch: "main",
    remote: "origin",
    buildCommand: null,
    restartCommand: null,
    restartKind: null,
    systemdUnit: null,
    composeProject: null,
  },
});

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

function setup(): Database {
  const db = createTestDb();
  databases.push(db);
  return db;
}

function insertJob(
  db: Database,
  serverId: string,
  values: {
    kind?: string;
    status?: string;
    createdAt: number;
    serviceId?: string | null;
  },
): string {
  const id = nanoid();
  db.insert(jobs)
    .values({
      id,
      kind: values.kind ?? "check",
      serverId,
      serviceId: values.serviceId ?? null,
      status: values.status ?? "queued",
      createdAt: values.createdAt,
    })
    .run();

  return id;
}

describe("getOverviewData", () => {
  it("summarizes servers, update/unknown counts, active jobs, last checks and recent jobs", async () => {
    const db = setup();
    const online = createServer(db, {
      name: "alpha",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: CONFIRMED,
      status: "online",
      lastCheckAt: 5_000,
      lastSuccessfulCheckAt: 4_000,
    });
    const offline = createServer(db, {
      name: "beta",
      host: "192.0.2.11",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: CONFIRMED,
      status: "offline",
      lastCheckAt: 6_000,
      lastSuccessfulCheckAt: null,
    });

    const update = upsertDiscoveredService(
      db,
      online.id,
      gitCandidate("api", "/srv/api"),
      1_000,
    ).service;
    setServiceState(db, update.id, "enabled");
    updateServiceCheck(
      db,
      update.id,
      {
        status: "update_available",
        currentVersion: "abc",
        availableVersion: "def",
        updateAvailable: true,
        details: {},
      },
      2_000,
    );

    const current = upsertDiscoveredService(
      db,
      online.id,
      gitCandidate("web", "/srv/web"),
      1_000,
    ).service;
    updateServiceCheck(
      db,
      current.id,
      {
        status: "ok",
        currentVersion: "1.0.0",
        availableVersion: null,
        updateAvailable: false,
        details: {},
      },
      3_000,
    );

    const unknown = upsertDiscoveredService(
      db,
      offline.id,
      gitCandidate("worker", "/srv/worker"),
      1_000,
    ).service;

    const failed = upsertDiscoveredService(
      db,
      offline.id,
      gitCandidate("db", "/srv/db"),
      1_000,
    ).service;
    updateServiceCheck(
      db,
      failed.id,
      {
        status: "error",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
        errorMessage: "connection failed",
      },
      4_500,
    );

    insertJob(db, online.id, { status: "queued", createdAt: 100, serviceId: update.id });
    insertJob(db, online.id, { status: "running", createdAt: 200, serviceId: current.id });
    const finishedId = insertJob(db, offline.id, {
      status: "succeeded",
      createdAt: 300,
      serviceId: unknown.id,
    });

    const overview = await getOverviewData(db, NOW);

    expect(overview.servers).toHaveLength(2);
    expect(overview.servers.map((server) => server.name).sort()).toEqual(["alpha", "beta"]);
    expect(overview.updates).toBe(1);
    expect(overview.unknown).toBe(1);
    expect(overview.counts).toMatchObject({
      servers: 2,
      serversOnline: 1,
      serversOffline: 1,
      serversUnknown: 0,
      services: 4,
      updates: 1,
      unknown: 1,
      upToDate: 1,
      errors: 1,
      activeJobs: 2,
    });
    expect(overview.activeJobs.map((job) => job.status).sort()).toEqual(["queued", "running"]);
    expect(overview.lastCheck).toBe(6_000);
    expect(overview.lastSuccessfulCheck).toBe(4_000);
    expect(overview.recentJobs).toHaveLength(3);
    expect(overview.recentJobs[0]?.id).toBe(finishedId);
    expect(overview.recentJobs[0]?.status).toBe("succeeded");
    expect(overview.recentJobs[0]?.serverName).toBe("beta");

    // Unknown is a separate state, never "no updates".
    expect(overview.counts.unknown).toBe(1);
    expect(overview.counts.upToDate).toBe(1);
    expect(overview.counts.updates).toBe(1);
  });

  it("returns zeroed counts and no jobs for an empty registry", async () => {
    const overview = await getOverviewData(setup(), NOW);

    expect(overview.servers).toEqual([]);
    expect(overview.updates).toBe(0);
    expect(overview.unknown).toBe(0);
    expect(overview.counts).toMatchObject({
      servers: 0,
      serversOnline: 0,
      serversOffline: 0,
      serversUnknown: 0,
      services: 0,
      updates: 0,
      unknown: 0,
      upToDate: 0,
      errors: 0,
      activeJobs: 0,
    });
    expect(overview.activeJobs).toEqual([]);
    expect(overview.recentJobs).toEqual([]);
    expect(overview.lastCheck).toBeNull();
    expect(overview.lastSuccessfulCheck).toBeNull();
  });
});

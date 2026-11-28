import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/db/client";
import { createJob, finishJob } from "@/lib/db/repositories/jobs";
import {
  createServer,
  setServerCheckTimes,
  updateServerStatus,
} from "@/lib/db/repositories/servers";
import { updateServiceCheck, upsertDiscoveredService } from "@/lib/db/repositories/services";
import type { ServiceCandidate } from "@/lib/domain/types";
import { getOverviewData } from "@/lib/views/overview";

import { createTestDb } from "../../helpers/db";

function addServer(db: Database, name: string, host: string): ReturnType<typeof createServer> {
  return createServer(db, {
    name,
    host,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${name}`,
  });
}

function systemdCandidate(name: string): ServiceCandidate {
  return {
    type: "systemd",
    name,
    identifier: `${name}.service`,
    path: null,
    config: { unit: `${name}.service`, repoPath: null, updateCommand: null },
  };
}

describe("getOverviewData", () => {
  it("aggregates server counts, updates, active jobs and the latest check", async () => {
    const db = createTestDb();
    const alpha = addServer(db, "alpha", "192.0.2.10");
    const beta = addServer(db, "beta", "192.0.2.11");

    updateServerStatus(db, alpha.id, { status: "online" });
    updateServerStatus(db, beta.id, { status: "offline" });
    setServerCheckTimes(db, alpha.id, { lastCheckAt: 900, lastAptCheckAt: 700 });
    // A timestamp in the future must not win over checks that already happened.
    setServerCheckTimes(db, beta.id, { lastAptCheckAt: 5_000 });

    const alphaService = upsertDiscoveredService(
      db,
      alpha.id,
      systemdCandidate("api"),
      100,
    ).service;
    const betaService = upsertDiscoveredService(db, beta.id, systemdCandidate("web"), 100).service;
    updateServiceCheck(
      db,
      alphaService.id,
      {
        status: "update_available",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        updateAvailable: true,
        details: {},
      },
      950,
    );
    updateServiceCheck(
      db,
      betaService.id,
      {
        status: "ok",
        currentVersion: "2.0.0",
        availableVersion: "2.0.0",
        updateAvailable: false,
        details: {},
      },
      940,
    );

    const active = createJob(db, { kind: "check", serverId: alpha.id });
    const finished = createJob(db, { kind: "scan", serverId: beta.id });
    finishJob(db, finished.id, { status: "succeeded", finishedAt: 960 });

    const overview = await getOverviewData(db, 1_000);

    expect(overview.servers).toHaveLength(2);
    expect(overview.online).toBe(1);
    expect(overview.offline).toBe(1);
    expect(overview.unknown).toBe(0);
    expect(overview.updates).toBe(1);
    expect(overview.activeJobs).toBe(1);
    expect(overview.lastCheck).toBe(900);
    expect(overview.recentJobs).toHaveLength(2);
    expect(overview.recentJobs.map((job) => job.id)).toContain(active.id);
    expect(overview.recentJobs.map((job) => job.id)).toContain(finished.id);
    expect(overview.recentJobs.find((job) => job.id === finished.id)?.serverName).toBe("beta");
  });

  it("returns empty aggregates when nothing has been added", async () => {
    const db = createTestDb();

    const overview = await getOverviewData(db, 1_000);

    expect(overview.servers).toEqual([]);
    expect(overview.updates).toBe(0);
    expect(overview.activeJobs).toBe(0);
    expect(overview.lastCheck).toBeNull();
    expect(overview.recentJobs).toEqual([]);
  });
});

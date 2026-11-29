import { describe, expect, it } from "vitest";

import { insertServiceCheck } from "@/lib/db/repositories/checks";
import { createJob, finishJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { setServiceState, upsertDiscoveredService } from "@/lib/db/repositories/services";
import { getServiceDetail } from "@/lib/views/service-detail";

import { createTestDb } from "../../helpers/db";

const NOW = 5_000;

function systemdService(
  db: ReturnType<typeof createTestDb>,
  serverId: string,
  unit: string,
  createdAt: number,
): string {
  return upsertDiscoveredService(
    db,
    serverId,
    {
      type: "systemd",
      name: unit,
      identifier: unit,
      path: null,
      config: { unit, repoPath: null, updateCommand: null },
    },
    createdAt,
  ).service.id;
}

describe("getServiceDetail", () => {
  it("loads the service with its checks and jobs newest first", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "alpha",
      host: "192.0.2.50",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:service-detail",
    });
    const serviceId = systemdService(db, server.id, "api.service", NOW);
    const otherId = systemdService(db, server.id, "worker.service", NOW);
    setServiceState(db, serviceId, "enabled");

    insertServiceCheck(
      db,
      serviceId,
      {
        status: "ok",
        currentVersion: "1.0.0",
        availableVersion: "1.0.0",
        updateAvailable: false,
        details: { reason: "first" },
      },
      1_000,
    );
    insertServiceCheck(
      db,
      serviceId,
      {
        status: "update_available",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
        updateAvailable: true,
        details: { reason: "second" },
      },
      2_000,
    );
    insertServiceCheck(
      db,
      otherId,
      {
        status: "unknown",
        currentVersion: null,
        availableVersion: null,
        updateAvailable: false,
        details: {},
      },
      3_000,
    );

    const older = createJob(db, {
      kind: "check",
      serverId: server.id,
      serviceId,
    });
    finishJob(db, older.id, { status: "succeeded", finishedAt: 3_500 });
    const newer = createJob(db, {
      kind: "apply",
      serverId: server.id,
      serviceId,
    });
    createJob(db, { kind: "check", serverId: server.id, serviceId: otherId });

    const detail = await getServiceDetail(db, serviceId);

    expect(detail).not.toBeNull();
    if (detail === null) {
      return;
    }

    expect(detail.service.id).toBe(serviceId);
    expect(detail.service.state).toBe("enabled");
    expect(detail.checks.map((check) => check.checkedAt)).toEqual([2_000, 1_000]);
    expect(detail.checks.map((check) => check.details.reason)).toEqual(["second", "first"]);
    expect(detail.jobs.map((job) => job.id)).toEqual([newer.id, older.id]);
    expect(detail.jobs.every((job) => job.serviceId === serviceId)).toBe(true);
  });

  it("returns null for an unknown service", async () => {
    const db = createTestDb();

    await expect(getServiceDetail(db, "missing")).resolves.toBeNull();
  });
});

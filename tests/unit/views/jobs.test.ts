import { describe, expect, it } from "vitest";

import { createBatch, createJob, finishJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { getJobsPageData } from "@/lib/views/jobs";
import { createTestDb } from "../../helpers/db";

describe("getJobsPageData", () => {
  it("returns rows with server/service labels and batch progress", async () => {
    const db = createTestDb();
    const first = createServer(db, {
      name: "alpha",
      host: "192.0.2.30",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const second = createServer(db, {
      name: "beta",
      host: "192.0.2.31",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const service = upsertDiscoveredService(
      db,
      first.id,
      {
        type: "systemd",
        name: "demo.service",
        identifier: "demo.service",
        path: null,
        config: { unit: "demo.service", repoPath: null, updateCommand: null },
      },
      1_000,
    ).service;

    const batch = createBatch(db, [
      { kind: "apply", serverId: first.id, serviceId: service.id },
      { kind: "apply", serverId: second.id },
      { kind: "apply", serverId: first.id },
    ]);
    finishJob(db, batch.jobs[0]!.id, { status: "succeeded", finishedAt: 2_000 });
    finishJob(db, batch.jobs[1]!.id, { status: "failed", finishedAt: 2_000 });
    createJob(db, { kind: "scan", serverId: second.id });

    const data = await getJobsPageData(db, { batchId: batch.batchId }, { limit: 10, offset: 0 });

    expect(data.total).toBe(3);
    expect(data.rows).toHaveLength(3);
    expect(data.batchProgress).toMatchObject({
      batchId: batch.batchId,
      total: 3,
      finished: 2,
      failed: 1,
    });
    expect(data.rows.every((row) => row.batchProgress?.total === 3)).toBe(true);

    const byId = new Map(data.rows.map((row) => [row.id, row]));
    expect(byId.get(batch.jobs[0]!.id)?.serverName).toBe("alpha");
    expect(byId.get(batch.jobs[0]!.id)?.serviceName).toBe("demo.service");
    expect(byId.get(batch.jobs[1]!.id)?.serverName).toBe("beta");
    expect(byId.get(batch.jobs[1]!.id)?.serviceName).toBeNull();
  });

  it("paginates and filters by status", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "gamma",
      host: "192.0.2.32",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:abc",
    });
    const first = createJob(db, { kind: "scan", serverId: server.id });
    const second = createJob(db, { kind: "check", serverId: server.id });
    const third = createJob(db, { kind: "scan", serverId: server.id });
    finishJob(db, second.id, { status: "failed", finishedAt: 2_000 });

    const pageOne = await getJobsPageData(db, {}, { limit: 2, offset: 0 });
    expect(pageOne.total).toBe(3);
    expect(pageOne.rows).toHaveLength(2);
    expect(pageOne.batchProgress).toBeNull();

    const pageTwo = await getJobsPageData(db, {}, { limit: 2, offset: 2 });
    expect(pageTwo.rows).toHaveLength(1);
    expect([first.id, second.id, third.id]).toContain(pageTwo.rows[0]?.id);

    const failed = await getJobsPageData(db, { status: "failed" }, { limit: 10, offset: 0 });
    expect(failed.total).toBe(1);
    expect(failed.rows[0]?.id).toBe(second.id);
    expect(failed.rows[0]?.serverName).toBe("gamma");
  });
});

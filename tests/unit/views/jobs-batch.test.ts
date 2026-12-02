import { nanoid } from "nanoid";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { jobs, services } from "@/lib/db/schema";
import { recordBatchItems } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { batchProgressShouldPoll, getJobsPageData } from "@/lib/views/jobs";
import { createTestDb } from "../../helpers/db";

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.$client.close();
  }
});

function setup() {
  const db = createTestDb();
  databases.push(db);
  const server = createServer(db, {
    name: "vps-1",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
  });
  for (let index = 1; index <= 4; index += 1) {
    db.insert(services)
      .values({
        id: `svc-${index}`,
        serverId: server.id,
        type: "git",
        name: `repo-${index}`,
        identifier: `/srv/repo-${index}`,
        path: `/srv/repo-${index}`,
        config: JSON.stringify({
          repoPath: `/srv/repo-${index}`,
          branch: null,
          remote: null,
          buildCommand: null,
          restartCommand: null,
          restartKind: null,
          systemdUnit: null,
          composeProject: null,
        }),
        state: "enabled",
        status: "unknown",
        createdAt: 1_000,
        updatedAt: 1_000,
      })
      .run();
  }

  return { db, server };
}

function insertBatchJob(
  db: Database,
  serverId: string,
  batchId: string,
  values: { status: string; createdAt: number; result?: unknown; serviceId?: string | null },
) {
  const id = nanoid();
  db.insert(jobs)
    .values({
      id,
      kind: "check",
      serverId,
      serviceId: values.serviceId ?? null,
      batchId,
      status: values.status,
      createdAt: values.createdAt,
      result: values.result === undefined ? null : JSON.stringify(values.result),
    })
    .run();

  return id;
}

describe("batch job progress", () => {
  it("returns whole-batch counts, per-item results and warnings independent of the table page", async () => {
    const { db, server } = setup();
    insertBatchJob(db, server.id, "batch-1", {
      status: "succeeded",
      createdAt: 1_000,
      result: {
        items: [
          { serviceId: "svc-1", status: "update_available" },
          { serviceId: "svc-2", status: "error", errorCode: "COMMAND_FAILED" },
        ],
        warnings: ["svc-2: failed"],
      },
    });
    insertBatchJob(db, server.id, "batch-1", {
      status: "queued",
      createdAt: 2_000,
    });
    insertBatchJob(db, server.id, "other-batch", {
      status: "failed",
      createdAt: 3_000,
    });

    const data = await getJobsPageData(db, { batchId: "batch-1" }, { page: 1, pageSize: 50 });

    expect(data.total).toBe(2);
    expect(data.batchCounts).toEqual({ succeeded: 1, queued: 1 });
    expect(data.batchItems).toEqual([
      { serviceId: "svc-1", status: "update_available" },
      { serviceId: "svc-2", status: "error", errorCode: "COMMAND_FAILED" },
    ]);
    expect(data.batchHasWarnings).toBe(true);
  });

  it("keeps created, skipped, unsupported and failed outcomes across every page", async () => {
    const { db, server } = setup();
    let jobId = "";
    for (let index = 0; index < 51; index += 1) {
      jobId = insertBatchJob(db, server.id, "batch-ledger", {
        status: "queued",
        createdAt: 1_000 + index,
        serviceId: index === 0 ? "svc-1" : null,
      });
    }
    recordBatchItems(
      db,
      "batch-ledger",
      [
        { serviceId: "svc-1", outcome: "created", jobId, position: 0 },
        { serviceId: "svc-2", outcome: "skipped", position: 1 },
        {
          serviceId: "svc-3",
          outcome: "unsupported",
          code: "APPLY_NOT_SUPPORTED",
          position: 2,
        },
        { serviceId: "svc-4", outcome: "failed", code: "PREVIEW_STALE", position: 3 },
      ],
      1_000,
    );

    const data = await getJobsPageData(db, { batchId: "batch-ledger" }, { page: 2, pageSize: 50 });

    expect(data.total).toBe(51);
    expect(data.batchOutcomeCounts).toEqual({
      created: 1,
      skipped: 1,
      unsupported: 1,
      failed: 1,
    });
    expect(data.batchItemOutcomes?.map((item) => [item.serviceId, item.outcome])).toEqual([
      ["svc-1", "created"],
      ["svc-2", "skipped"],
      ["svc-3", "unsupported"],
      ["svc-4", "failed"],
    ]);
  });

  it("summarizes every job when a batch spans more than one summary page", async () => {
    const { db, server } = setup();
    for (let index = 0; index < 101; index += 1) {
      insertBatchJob(db, server.id, "batch-large", {
        status: index % 2 === 0 ? "succeeded" : "failed",
        createdAt: 1_000 + index,
      });
    }

    const data = await getJobsPageData(db, { batchId: "batch-large" }, { page: 1, pageSize: 50 });

    expect(Object.values(data.batchCounts ?? {}).reduce((sum, value) => sum + value, 0)).toBe(101);
    expect(data.batchCounts).toMatchObject({ succeeded: 51, failed: 50 });
  });

  it("polls only while a filtered batch still has active jobs", () => {
    expect(batchProgressShouldPoll("batch-1", ["queued", "succeeded"])).toBe(true);
    expect(batchProgressShouldPoll("batch-1", ["running"])).toBe(true);
    expect(batchProgressShouldPoll("batch-1", ["succeeded", "failed"])).toBe(false);
    expect(batchProgressShouldPoll(undefined, ["queued"])).toBe(false);
    expect(batchProgressShouldPoll("", ["queued"])).toBe(false);
  });

  it("does not expose batch summaries when no batch filter is active", async () => {
    const { db, server } = setup();
    insertBatchJob(db, server.id, "batch-1", { status: "queued", createdAt: 1_000 });

    const data = await getJobsPageData(db, {}, { page: 1, pageSize: 50 });

    expect(data.batchCounts).toBeUndefined();
    expect(data.batchItems).toBeUndefined();
  });
});

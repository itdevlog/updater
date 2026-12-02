import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "@/lib/db";
import { createBatch, enqueueJob, getJob, listJobs } from "@/lib/db/repositories/jobs";
import {
  appendJobLog,
  deleteJobLogsBefore,
  deleteJobsBefore,
  getJobLogText,
  getMaxLogSeq,
  listJobLogsAfter,
} from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { jobLogs, jobs } from "@/lib/db/schema";
import { hashCommandPlan, type CommandPlan } from "@/lib/domain/command-plan";
import {
  parseJobPayload,
  parseJobResult,
  serializeJobPayload,
  type ApplyJobPayload,
  type JobPayload,
  type JobResult,
} from "@/lib/domain/job";
import type { Service } from "@/lib/domain/service";
import type { ServiceCandidate } from "@/lib/domain/types";
import { cancelQueuedJob, claimNextJob, finishJob } from "@/lib/jobs/queue";
import { createTestDb } from "../../helpers/db";

const NOW = 1_700_000_000_000;

const PLAN: CommandPlan = {
  version: 1,
  steps: [
    {
      phase: "preflight",
      command: "test -d /srv/demo",
      mutating: false,
      stopOnFailure: true,
      labelKey: "apply.preflight.directory",
    },
    {
      phase: "mutate",
      command: "git -C /srv/demo pull --ff-only",
      mutating: true,
      stopOnFailure: true,
      labelKey: "apply.mutate.pull",
    },
  ],
};

function candidate(identifier: string): ServiceCandidate {
  return {
    type: "compose",
    name: identifier,
    identifier,
    path: `/srv/${identifier}`,
    config: {
      projectName: identifier,
      configFiles: [`/srv/${identifier}/compose.yml`],
      workdir: `/srv/${identifier}`,
      buildServices: ["api"],
    },
  };
}

function applyPayload(service: Service): ApplyJobPayload {
  return {
    kind: "apply",
    serviceUpdatedAt: service.updatedAt,
    configSnapshot: service.config,
    commandPlan: PLAN,
    commandPlanHash: hashCommandPlan(PLAN),
  };
}

describe("job repository", () => {
  const databases: Database[] = [];
  let hostCounter = 0;

  afterEach(() => {
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function db() {
    const database = createTestDb();
    databases.push(database);
    return database;
  }

  function server(database: Database, name = "server") {
    hostCounter += 1;
    return createServer(database, {
      name,
      host: `192.0.2.${hostCounter}`,
      username: "root",
      keyFile: "id_ed25519",
    });
  }

  function service(database: Database, serverId: string, identifier = "demo") {
    return upsertDiscoveredService(database, serverId, candidate(identifier), NOW).service;
  }

  it("creates a queued job with defaults and reads it back", () => {
    const database = db();
    const target = server(database);
    const before = Date.now();

    const result = enqueueJob(database, {
      kind: "check",
      serverId: target.id,
    });

    expect(result.outcome).toBe("created");
    expect(result.job).toMatchObject({
      kind: "check",
      serverId: target.id,
      serviceId: null,
      batchId: null,
      status: "queued",
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      errorCode: null,
      errorMessage: null,
      logBytes: 0,
      createdBy: "user",
      cancelRequestedAt: null,
      payload: null,
      result: null,
    });
    expect(result.job.id).toHaveLength(21);
    expect(result.job.createdAt).toBeGreaterThanOrEqual(before);
    expect(getJob(database, result.job.id)).toEqual(result.job);
    expect(getJob(database, "missing")).toBeUndefined();
  });

  it("round-trips apply payloads and structured results", () => {
    const database = db();
    const target = server(database);
    const demo = service(database, target.id);
    const payload = applyPayload(demo);

    const created = enqueueJob(database, {
      kind: "apply",
      serverId: target.id,
      serviceId: demo.id,
      payload,
    });

    expect(created.job.payload).not.toBeNull();
    expect(parseJobPayload(created.job.kind, created.job.payload)).toEqual(payload);

    const claimed = claimNextJob(database, { activeServers: new Set(), now: 10 });
    expect(claimed?.id).toBe(created.job.id);

    const jobResult: JobResult = {
      phase: "postcheck",
      remoteChange: "confirmed",
      counts: { succeeded: 1, failed: 0, skipped: 1 },
      items: [
        { serviceId: demo.id, status: "ok" },
        { serviceId: "other", status: "skipped", errorMessage: "disabled" },
      ],
      warnings: ["Best-effort recheck failed"],
      recheck: { performed: true, ok: false, errorCode: "COMMAND_FAILED" },
    };

    expect(
      finishJob(database, created.job.id, {
        status: "failed",
        finishedAt: 11,
        errorCode: "BUILD_FAILED",
        errorMessage: "npm run build exited with 1",
        result: jobResult,
      }),
    ).toBe(true);

    const finished = getJob(database, created.job.id);
    expect(finished?.status).toBe("failed");
    expect(finished?.errorCode).toBe("BUILD_FAILED");
    expect(finished?.errorMessage).toBe("npm run build exited with 1");
    expect(parseJobResult(finished?.result)).toEqual(jobResult);
  });

  it("rejects malformed structured results without writing", () => {
    const database = db();
    const target = server(database);
    const demo = service(database, target.id);
    const job = enqueueJob(database, {
      kind: "check",
      serverId: target.id,
      serviceId: demo.id,
    }).job;
    expect(claimNextJob(database, { activeServers: new Set(), now: 1 })?.id).toBe(job.id);

    const invalidResults: unknown[] = [
      { items: [{ serviceId: demo.id, status: "bogus" }] },
      { items: [{ serviceId: "", status: "ok" }] },
      { counts: { succeeded: "1", failed: 0, skipped: 0 } },
      { counts: { succeeded: -1, failed: 0, skipped: 0 } },
      { recheck: { performed: "yes" } },
      { recheck: { performed: true, ok: "no" } },
    ];

    for (const result of invalidResults) {
      expect(() =>
        finishJob(database, job.id, {
          status: "succeeded",
          finishedAt: 2,
          result: result as JobResult,
        }),
      ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
      expect(getJob(database, job.id)?.status).toBe("running");
    }

    expect(
      finishJob(database, job.id, {
        status: "succeeded",
        finishedAt: 3,
        result: {
          counts: { succeeded: 1, failed: 0, skipped: 0 },
          recheck: { performed: true, ok: true },
        },
      }),
    ).toBe(true);
    expect(parseJobResult(getJob(database, job.id)?.result)).toEqual({
      counts: { succeeded: 1, failed: 0, skipped: 0 },
      recheck: { performed: true, ok: true },
    });
  });

  it("normalizes enqueue payloads that omit the redundant kind", () => {
    const database = db();
    const target = server(database);
    const demo = service(database, target.id);
    const { kind, ...barePayload } = applyPayload(demo);
    expect(kind).toBe("apply");

    const created = enqueueJob(database, {
      kind: "apply",
      serverId: target.id,
      serviceId: demo.id,
      payload: barePayload,
    });

    expect(parseJobPayload(created.job.kind, created.job.payload)).toEqual({
      ...barePayload,
      kind: "apply",
    });
  });

  it("rejects invalid, missing, and mismatched payloads before inserting", () => {
    const database = db();
    const target = server(database);
    const demo = service(database, target.id);
    const payload = applyPayload(demo);

    expect(() =>
      enqueueJob(database, {
        kind: "apply",
        serverId: target.id,
        serviceId: demo.id,
      } as never),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(() =>
      enqueueJob(database, {
        kind: "apply",
        serverId: target.id,
        serviceId: demo.id,
        payload: { ...payload, commandPlan: { version: 2, steps: [] } } as never,
      }),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(() =>
      enqueueJob(database, {
        kind: "apt_apply",
        serverId: target.id,
        payload: { ...payload, kind: "apply" } as unknown as JobPayload,
      }),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(() =>
      enqueueJob(database, {
        kind: "scan",
        serverId: target.id,
        payload,
      } as never),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(() =>
      enqueueJob(database, {
        kind: "apply",
        serverId: target.id,
        serviceId: demo.id,
        payload: { ...payload, configSnapshot: { arbitrary: true } } as never,
      }),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(() => parseJobPayload("check", JSON.stringify({ kind: "check" }))).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    expect(() => serializeJobPayload("check", payload as never)).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    expect(() =>
      parseJobPayload("apply", JSON.stringify({ ...payload, kind: "apt_apply" })),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(database.select().from(jobs).all()).toHaveLength(0);
  });

  it("rejects service references owned by another server before writing", () => {
    const database = db();
    const firstServer = server(database, "owner-one");
    const secondServer = server(database, "owner-two");
    const firstService = service(database, firstServer.id, "owned-one");
    const secondService = service(database, secondServer.id, "owned-two");

    expect(() =>
      enqueueJob(database, {
        kind: "check",
        serverId: firstServer.id,
        serviceId: secondService.id,
      }),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    expect(() =>
      enqueueJob(database, {
        kind: "apply",
        serverId: firstServer.id,
        serviceId: secondService.id,
        payload: applyPayload(secondService),
      }),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    expect(database.select().from(jobs).all()).toHaveLength(0);

    expect(() =>
      createBatch(database, [
        {
          kind: "check",
          serverId: firstServer.id,
          serviceId: firstService.id,
        },
        {
          kind: "apply",
          serverId: firstServer.id,
          serviceId: secondService.id,
          payload: applyPayload(secondService),
        },
      ]),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    expect(database.select().from(jobs).all()).toHaveLength(0);
  });

  it("deduplicates equivalent checks and conflicting server operations", () => {
    const database = db();
    const firstServer = server(database, "first");
    const secondServer = server(database, "second");
    const thirdServer = server(database, "third");
    const firstOwned = service(database, firstServer.id, "first-owned");
    const first = service(database, secondServer.id, "one");
    const second = service(database, secondServer.id, "two");

    const serverWide = enqueueJob(database, {
      kind: "check",
      serverId: firstServer.id,
    }).job;
    expect(enqueueJob(database, { kind: "check", serverId: firstServer.id })).toEqual({
      outcome: "duplicate",
      job: serverWide,
    });

    expect(
      enqueueJob(database, {
        kind: "check",
        serverId: firstServer.id,
        serviceId: firstOwned.id,
      }),
    ).toEqual({ outcome: "duplicate", job: serverWide });

    const serviceCheck = enqueueJob(database, {
      kind: "check",
      serverId: secondServer.id,
      serviceId: first.id,
    }).job;
    expect(
      enqueueJob(database, {
        kind: "check",
        serverId: secondServer.id,
        serviceId: first.id,
      }),
    ).toEqual({ outcome: "duplicate", job: serviceCheck });
    expect(
      enqueueJob(database, {
        kind: "check",
        serverId: secondServer.id,
        serviceId: second.id,
      }).outcome,
    ).toBe("created");

    const applyService = service(database, thirdServer.id, "three");
    const distinctApplyService = service(database, thirdServer.id, "four");
    const apply = enqueueJob(database, {
      kind: "apply",
      serverId: thirdServer.id,
      serviceId: applyService.id,
      payload: applyPayload(applyService),
    }).job;
    expect(
      enqueueJob(database, {
        kind: "check",
        serverId: thirdServer.id,
      }),
    ).toEqual({ outcome: "duplicate", job: apply });
    expect(
      enqueueJob(database, {
        kind: "apply",
        serverId: thirdServer.id,
        serviceId: applyService.id,
        payload: applyPayload(applyService),
      }),
    ).toEqual({ outcome: "duplicate", job: apply });
    expect(
      enqueueJob(database, {
        kind: "apply",
        serverId: thirdServer.id,
        serviceId: distinctApplyService.id,
        payload: applyPayload(distinctApplyService),
      }).outcome,
    ).toBe("created");

    cancelQueuedJob(database, serverWide.id, NOW);
    expect(
      enqueueJob(database, {
        kind: "check",
        serverId: firstServer.id,
        serviceId: firstOwned.id,
      }).outcome,
    ).toBe("created");
  });

  it("creates one batch while preserving per-item outcomes", () => {
    const database = db();
    const firstServer = server(database, "batch-one");
    const secondServer = server(database, "batch-two");

    const result = createBatch(database, [
      { kind: "check", serverId: firstServer.id },
      { kind: "check", serverId: firstServer.id },
      { kind: "check", serverId: secondServer.id },
    ]);

    expect(result.batchId).toHaveLength(21);
    expect(result.items.map((item) => item.outcome)).toEqual(["created", "duplicate", "created"]);
    expect(result.items[0]?.job.batchId).toBe(result.batchId);
    expect(result.items[1]?.job.id).toBe(result.items[0]?.job.id);
    expect(result.items[1]?.job.batchId).toBe(result.batchId);
    expect(result.items[2]?.job.batchId).toBe(result.batchId);

    const batch = listJobs(database, { batchId: result.batchId }, { page: 1, pageSize: 50 });
    expect(batch.total).toBe(2);
    expect(batch.rows.map((row) => row.id).sort()).toEqual(
      [result.items[0]?.job.id, result.items[2]?.job.id].sort(),
    );
  });

  it("rolls back the whole batch when one item is invalid", () => {
    const database = db();
    const target = server(database);

    expect(() =>
      createBatch(database, [
        { kind: "check", serverId: target.id },
        { kind: "apply", serverId: target.id, serviceId: "missing", payload: undefined } as never,
      ]),
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    expect(database.select().from(jobs).all()).toHaveLength(0);
  });

  it("keeps distinct service-scoped applies in one batch and serializes them on claim", () => {
    const database = db();
    const target = server(database, "batch-apply");
    const first = service(database, target.id, "apply-one");
    const second = service(database, target.id, "apply-two");
    const third = service(database, target.id, "apply-three");

    const result = createBatch(database, [
      {
        kind: "apply",
        serverId: target.id,
        serviceId: first.id,
        payload: applyPayload(first),
      },
      {
        kind: "apply",
        serverId: target.id,
        serviceId: second.id,
        payload: applyPayload(second),
      },
      {
        kind: "apply",
        serverId: target.id,
        serviceId: third.id,
        payload: applyPayload(third),
      },
    ]);

    expect(result.items.map((item) => item.outcome)).toEqual(["created", "created", "created"]);
    expect(new Set(result.items.map((item) => item.job.batchId))).toEqual(
      new Set([result.batchId]),
    );
    expect(database.select().from(jobs).all()).toHaveLength(3);

    expect(claimNextJob(database, { activeServers: new Set(), now: 1 })?.id).toBe(
      result.items[0]?.job.id,
    );
    expect(claimNextJob(database, { activeServers: new Set(), now: 2 })).toBeNull();
    expect(database.select().from(jobs).where(eq(jobs.status, "queued")).all()).toHaveLength(2);
  });

  it("lists jobs with filters and bounded, stable pages", () => {
    const database = db();
    const firstServer = server(database, "list-one");
    const secondServer = server(database, "list-two");
    const thirdServer = server(database, "list-three");

    const first = enqueueJob(database, { kind: "check", serverId: firstServer.id }).job;
    const second = enqueueJob(database, { kind: "check", serverId: secondServer.id }).job;
    const third = enqueueJob(database, { kind: "scan", serverId: thirdServer.id }).job;
    cancelQueuedJob(database, third.id, NOW);

    expect(listJobs(database, {}, { page: 1, pageSize: 50 }).total).toBe(3);
    expect(listJobs(database, { kind: "check" }, { page: 1, pageSize: 50 }).rows).toHaveLength(2);
    expect(
      listJobs(database, { serverId: firstServer.id }, { page: 1, pageSize: 50 }).rows.map(
        (row) => row.id,
      ),
    ).toEqual([first.id]);
    expect(
      listJobs(database, { status: "cancelled" }, { page: 1, pageSize: 50 }).rows.map(
        (row) => row.id,
      ),
    ).toEqual([third.id]);
    expect(
      listJobs(database, { status: "queued" }, { page: 1, pageSize: 100 }).rows.map(
        (row) => row.id,
      ),
    ).toEqual([second.id, first.id]);
    expect(listJobs(database, {}, { page: 2, pageSize: 50 }).rows).toEqual([]);
    expect(() => listJobs(database, {}, { page: 1, pageSize: 10 as never })).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });

  it("appends logs with monotonic sequence numbers and UTF-8 byte accounting", () => {
    const database = db();
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    const chunks = ["plain\n", "héllo\n", "🚀"];

    expect(appendJobLog(database, job.id, { stream: "system", chunk: chunks[0]! })).toBe(1);
    expect(appendJobLog(database, job.id, { stream: "stdout", chunk: chunks[1]! })).toBe(2);
    expect(
      appendJobLog(database, job.id, {
        stream: "stderr",
        chunk: chunks[2]!,
        createdAt: NOW,
      }),
    ).toBe(3);

    expect(getMaxLogSeq(database, job.id)).toBe(3);
    expect(getJobLogText(database, job.id)).toBe(chunks.join(""));
    expect(getJob(database, job.id)?.logBytes).toBe(Buffer.byteLength(chunks.join(""), "utf8"));
    expect(
      listJobLogsAfter(database, job.id, 1, 1).map((row) => ({ seq: row.seq, stream: row.stream })),
    ).toEqual([{ seq: 2, stream: "stdout" }]);
    expect(listJobLogsAfter(database, job.id, 2, 10).map((row) => row.seq)).toEqual([3]);
    expect(listJobLogsAfter(database, job.id, 3, 10)).toEqual([]);
    expect(listJobLogsAfter(database, job.id, 0, 0)).toEqual([]);
    expect(getMaxLogSeq(database, "missing")).toBe(0);
    expect(getJobLogText(database, "missing")).toBe("");

    expect(() => appendJobLog(database, job.id, { stream: "other" as never, chunk: "x" })).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    expect(() => appendJobLog(database, "missing", { stream: "stdout", chunk: "x" })).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    expect(database.select().from(jobLogs).where(eq(jobLogs.jobId, job.id)).all()).toHaveLength(3);
  });

  it("deletes old logs in bounded batches without touching active jobs", () => {
    const database = db();
    const activeServer = server(database, "active");
    const finishedServer = server(database, "finished");
    const active = enqueueJob(database, { kind: "check", serverId: activeServer.id }).job;

    const finishedJobs = [1, 2, 3, 4, 5].map(() => {
      const job = enqueueJob(database, { kind: "scan", serverId: finishedServer.id }).job;
      cancelQueuedJob(database, job.id, NOW);
      return job;
    });

    for (const [index, job] of finishedJobs.entries()) {
      appendJobLog(database, job.id, {
        stream: "stdout",
        chunk: `line-${index}`,
        createdAt: index + 1,
      });
    }
    appendJobLog(database, active.id, {
      stream: "stdout",
      chunk: "active",
      createdAt: 1,
    });

    expect(deleteJobLogsBefore(database, 100, { batchSize: 2, maxBatches: 2 })).toBe(4);
    expect(database.select().from(jobLogs).where(eq(jobLogs.jobId, active.id)).all()).toHaveLength(
      1,
    );
    expect(getMaxLogSeq(database, finishedJobs[0]!.id)).toBe(0);
    expect(getMaxLogSeq(database, finishedJobs[4]!.id)).toBe(1);

    expect(deleteJobLogsBefore(database, 100, { batchSize: 500 })).toBe(1);
    expect(getJobLogText(database, active.id)).toBe("active");
    expect(getMaxLogSeq(database, finishedJobs[4]!.id)).toBe(0);
  });

  it("deletes old terminal jobs in bounded batches and cascades their logs", () => {
    const database = db();
    const activeServer = server(database, "active");
    const finishedServer = server(database, "finished");
    const active = enqueueJob(database, { kind: "check", serverId: activeServer.id }).job;

    const finishedJobs = [1, 2, 3, 4, 5, 6, 7].map((createdAt) => {
      const job = enqueueJob(database, { kind: "scan", serverId: finishedServer.id }).job;
      cancelQueuedJob(database, job.id, NOW);
      database.update(jobs).set({ createdAt }).where(eq(jobs.id, job.id)).run();
      appendJobLog(database, job.id, {
        stream: "stdout",
        chunk: `job-${createdAt}`,
        createdAt,
      });
      return job;
    });
    database.update(jobs).set({ createdAt: 0 }).where(eq(jobs.id, active.id)).run();

    expect(deleteJobsBefore(database, 100, { batchSize: 2, maxBatches: 2 })).toBe(4);

    const remaining = database.select().from(jobs).orderBy(jobs.createdAt).all();
    expect(remaining.map((row) => row.id)).toEqual([
      active.id,
      finishedJobs[4]!.id,
      finishedJobs[5]!.id,
      finishedJobs[6]!.id,
    ]);
    expect(database.select().from(jobLogs).all()).toHaveLength(3);
    expect(
      database.select().from(jobLogs).where(eq(jobLogs.jobId, finishedJobs[0]!.id)).all(),
    ).toEqual([]);

    expect(deleteJobsBefore(database, 100, { batchSize: 500 })).toBe(3);
    expect(database.select().from(jobs).all()).toEqual([
      expect.objectContaining({ id: active.id }),
    ]);
  });

  it("rejects invalid retention batch limits", () => {
    const database = db();

    expect(() => deleteJobLogsBefore(database, 100, { batchSize: 0 })).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    expect(() => deleteJobsBefore(database, 100, { maxBatches: -1 })).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });
});

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@/lib/db";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { hashCommandPlan, type CommandPlan } from "@/lib/domain/command-plan";
import type { ApplyJobPayload, AptApplyJobPayload } from "@/lib/domain/job";
import type { Service } from "@/lib/domain/service";
import { getJob } from "@/lib/db/repositories/jobs";
import {
  cancelQueuedJob,
  claimNextJob,
  countRunningJobs,
  finishJob,
  hasActiveJobForServer,
  hasActiveJobForService,
  recoverRunningJobs,
  requestRunningCancellation,
} from "@/lib/jobs/queue";
import { createTestDb, createTestFileDb, type TestFileDb } from "../../helpers/db";

const NOW = 1_700_000_000_000;

const PLAN: CommandPlan = {
  version: 1,
  steps: [
    {
      phase: "preflight",
      command: "true",
      mutating: false,
      stopOnFailure: true,
      labelKey: "apply.preflight",
    },
    {
      phase: "mutate",
      command: "docker compose pull",
      mutating: true,
      stopOnFailure: true,
      labelKey: "apply.pull",
    },
  ],
};

function applyPayload(service: Service): ApplyJobPayload {
  return {
    kind: "apply",
    serviceUpdatedAt: service.updatedAt,
    configSnapshot: service.config,
    commandPlan: PLAN,
    commandPlanHash: hashCommandPlan(PLAN),
  };
}

const aptPayload: AptApplyJobPayload = {
  kind: "apt_apply",
  commandPlan: PLAN,
  commandPlanHash: hashCommandPlan(PLAN),
};

type QueueWorkerOperation =
  | { operation: "claim" }
  | { operation: "cancel"; jobId: string }
  | { operation: "request-cancel"; jobId: string }
  | { operation: "finish-succeeded"; jobId: string };

interface QueueWorkerResult {
  operation: string;
  changed: boolean;
  jobId: string | null;
  serverId: string | null;
  status: string | null;
  cancelRequestedAt: number | null;
}

/**
 * Starts real OS processes, waits until every worker has opened the database,
 * then releases them together with a shared start timestamp.
 */
function runQueueWorkers(
  filename: string,
  operations: readonly QueueWorkerOperation[],
): Promise<QueueWorkerResult[]> {
  const workerPath = fileURLToPath(new URL("../../helpers/claim-worker.ts", import.meta.url));
  const children = operations.map((operation) =>
    fork(workerPath, [filename, operation.operation, "jobId" in operation ? operation.jobId : ""], {
      execArgv: ["--import", "tsx"],
      cwd: process.cwd(),
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    }),
  );

  return new Promise((resolve, reject) => {
    const results: QueueWorkerResult[] = [];
    let ready = 0;
    let exited = 0;
    let settled = false;
    let stderr = "";

    const timer = setTimeout(() => {
      fail(new Error(`Queue workers timed out. stderr: ${stderr}`));
    }, 25_000);

    function cleanup(): void {
      clearTimeout(timer);
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }
    }

    function fail(error: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }

    function maybeResolve(): void {
      if (!settled && results.length === operations.length && exited === operations.length) {
        settled = true;
        clearTimeout(timer);
        resolve(results);
      }
    }

    for (const child of children) {
      child.stderr?.on("data", (chunk: Buffer | string) => {
        stderr += String(chunk);
      });
      child.on("error", fail);
      child.on("message", (message: unknown) => {
        const value = message as {
          type?: string;
          operation?: string;
          changed?: boolean;
          jobId?: string | null;
          serverId?: string | null;
          status?: string | null;
          cancelRequestedAt?: number | null;
          message?: string;
        };
        if (value.type === "ready") {
          ready += 1;
          if (ready === operations.length) {
            const startAt = Date.now() + 250;
            for (const target of children) {
              if (target.connected) {
                target.send({ type: "go", startAt });
              }
            }
          }
          return;
        }
        if (value.type === "result") {
          results.push({
            operation: value.operation ?? "unknown",
            changed: value.changed === true,
            jobId: value.jobId ?? null,
            serverId: value.serverId ?? null,
            status: value.status ?? null,
            cancelRequestedAt: value.cancelRequestedAt ?? null,
          });
          maybeResolve();
          return;
        }
        if (value.type === "error") {
          fail(new Error(value.message ?? "Queue worker failed"));
        }
      });
      child.on("exit", (code) => {
        exited += 1;
        if (code !== 0 && !settled) {
          fail(new Error(`Queue worker exited with ${code}. stderr: ${stderr}`));
          return;
        }
        maybeResolve();
      });
    }
  });
}

function runClaimWorkers(filename: string, count: number): Promise<QueueWorkerResult[]> {
  return runQueueWorkers(
    filename,
    Array.from({ length: count }, () => ({ operation: "claim" }) as const),
  );
}

describe("job queue", () => {
  const databases: Database[] = [];
  let fileDb: TestFileDb | undefined;
  let hostCounter = 0;

  afterEach(() => {
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
    fileDb?.cleanup();
    fileDb = undefined;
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
      host: `198.51.100.${hostCounter}`,
      username: "root",
      keyFile: "id_ed25519",
    });
  }

  function service(database: Database, serverId: string, identifier = "demo") {
    return upsertDiscoveredService(
      database,
      serverId,
      {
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
      },
      NOW,
    ).service;
  }

  it("runs the documented queue, recovery, and cancellation flow", () => {
    const database = db();
    const s1 = server(database, "one");
    const s2 = server(database, "two");
    const demo = service(database, s2.id);
    const applyPayloadValue = applyPayload(demo);

    const a = enqueueJob(database, { kind: "check", serverId: s1.id, createdBy: "user" }).job;
    const duplicate = enqueueJob(database, { kind: "check", serverId: s1.id, createdBy: "user" });
    const c = enqueueJob(database, { kind: "check", serverId: s2.id, createdBy: "user" }).job;

    expect(duplicate).toEqual({ outcome: "duplicate", job: a });
    expect(claimNextJob(database, { activeServers: new Set(), now: 1 })?.id).toBe(a.id);
    expect(claimNextJob(database, { activeServers: new Set([s1.id]), now: 2 })?.id).toBe(c.id);
    expect(finishJob(database, a.id, { status: "succeeded", finishedAt: 3 })).toBe(true);
    expect(finishJob(database, a.id, { status: "failed", finishedAt: 4 })).toBe(false);
    expect(getJob(database, a.id)?.status).toBe("succeeded");
    expect(recoverRunningJobs(database, 4)).toBe(1);
    expect(getJob(database, c.id)?.status).toBe("interrupted");
    expect(getJob(database, c.id)?.finishedAt).toBe(4);

    const apply = enqueueJob(database, {
      kind: "apply",
      serverId: s2.id,
      serviceId: demo.id,
      payload: applyPayloadValue,
    }).job;
    expect(cancelQueuedJob(database, apply.id, 5)).toBe(true);
    expect(getJob(database, apply.id)?.status).toBe("cancelled");
    expect(getJob(database, apply.id)?.finishedAt).toBe(5);

    const readOnly = enqueueJob(database, {
      kind: "check",
      serverId: s2.id,
      serviceId: demo.id,
    }).job;
    expect(claimNextJob(database, { activeServers: new Set(), now: 6 })?.id).toBe(readOnly.id);
    expect(requestRunningCancellation(database, readOnly.id, 7)).toBe(true);
    expect(getJob(database, readOnly.id)?.cancelRequestedAt).toBe(7);
    expect(finishJob(database, readOnly.id, { status: "cancelled", finishedAt: 8 })).toBe(true);
    expect(finishJob(database, readOnly.id, { status: "succeeded", finishedAt: 9 })).toBe(false);
  });

  it("claims in creation order and skips servers supplied by the caller", () => {
    const database = db();
    const first = server(database, "first");
    const second = server(database, "second");
    const third = server(database, "third");

    const firstJob = enqueueJob(database, { kind: "check", serverId: first.id }).job;
    const secondJob = enqueueJob(database, { kind: "check", serverId: second.id }).job;
    const thirdJob = enqueueJob(database, { kind: "check", serverId: third.id }).job;
    expect(firstJob.createdAt).toBeLessThan(secondJob.createdAt);
    expect(secondJob.createdAt).toBeLessThan(thirdJob.createdAt);

    const claimed = claimNextJob(database, {
      activeServers: new Set([first.id]),
      now: NOW,
    });
    expect(claimed?.id).toBe(secondJob.id);
    expect(claimed).toMatchObject({ status: "running", startedAt: NOW });
    expect(claimNextJob(database, { activeServers: new Set(), now: NOW + 1 })?.id).toBe(
      firstJob.id,
    );
    expect(claimNextJob(database, { activeServers: new Set(), now: NOW + 2 })?.id).toBe(
      thirdJob.id,
    );
    expect(claimNextJob(database, { activeServers: new Set(), now: NOW + 3 })).toBeNull();
  });

  it("never leaves two running jobs on one server", () => {
    const database = db();
    const target = server(database);
    const firstService = service(database, target.id, "one");
    const secondService = service(database, target.id, "two");

    const first = enqueueJob(database, {
      kind: "check",
      serverId: target.id,
      serviceId: firstService.id,
    }).job;
    const second = enqueueJob(database, {
      kind: "check",
      serverId: target.id,
      serviceId: secondService.id,
    }).job;

    expect(claimNextJob(database, { activeServers: new Set(), now: 1 })?.id).toBe(first.id);
    expect(claimNextJob(database, { activeServers: new Set(), now: 2 })).toBeNull();
    expect(finishJob(database, first.id, { status: "succeeded", finishedAt: 3 })).toBe(true);
    expect(claimNextJob(database, { activeServers: new Set(), now: 4 })?.id).toBe(second.id);
  });

  it("does not reclaim a job from a second sequential connection", () => {
    fileDb = createTestFileDb();
    const secondDb = createDb(fileDb.filename);
    databases.push(secondDb);

    const target = server(fileDb.db);
    const queued = enqueueJob(fileDb.db, { kind: "check", serverId: target.id }).job;

    expect(claimNextJob(fileDb.db, { activeServers: new Set(), now: 10 })?.id).toBe(queued.id);
    expect(claimNextJob(secondDb, { activeServers: new Set(), now: 11 })).toBeNull();
    expect(countRunningJobs(secondDb)).toBe(1);
  });

  it("lets exactly one process claim the same job under real contention", async () => {
    const fileDatabase = createTestFileDb();
    fileDb = fileDatabase;
    const target = server(fileDatabase.db);
    const queued = enqueueJob(fileDatabase.db, { kind: "check", serverId: target.id }).job;

    const results = await runClaimWorkers(fileDatabase.filename, 4);
    const winners = results.filter((result) => result.jobId !== null);

    expect(winners).toHaveLength(1);
    expect(winners[0]).toMatchObject({
      jobId: queued.id,
      serverId: target.id,
      status: "running",
    });
    expect(results.filter((result) => result.jobId === null)).toHaveLength(3);
    expect(getJob(fileDatabase.db, queued.id)).toMatchObject({
      status: "running",
    });
    expect(countRunningJobs(fileDatabase.db)).toBe(1);
  }, 30_000);

  it("keeps one running job per server under overlapping process claims", async () => {
    const fileDatabase = createTestFileDb();
    fileDb = fileDatabase;
    const target = server(fileDatabase.db, "contended");
    const firstService = service(fileDatabase.db, target.id, "one");
    const secondService = service(fileDatabase.db, target.id, "two");
    const first = enqueueJob(fileDatabase.db, {
      kind: "check",
      serverId: target.id,
      serviceId: firstService.id,
    }).job;
    const second = enqueueJob(fileDatabase.db, {
      kind: "check",
      serverId: target.id,
      serviceId: secondService.id,
    }).job;

    const results = await runClaimWorkers(fileDatabase.filename, 4);
    const winners = results.filter((result) => result.jobId !== null);

    expect(winners).toHaveLength(1);
    expect(winners[0]?.serverId).toBe(target.id);
    expect([first.id, second.id]).toContain(winners[0]?.jobId);
    expect(countRunningJobs(fileDatabase.db)).toBe(1);
    expect(
      [first, second].filter((job) => getJob(fileDatabase.db, job.id)?.status === "queued"),
    ).toHaveLength(1);
  }, 30_000);

  it("resolves cancel-versus-claim under real process contention", async () => {
    const fileDatabase = createTestFileDb();
    fileDb = fileDatabase;
    const target = server(fileDatabase.db, "cancel-claim");
    const job = enqueueJob(fileDatabase.db, { kind: "check", serverId: target.id }).job;

    const results = await runQueueWorkers(fileDatabase.filename, [
      { operation: "cancel", jobId: job.id },
      { operation: "claim" },
    ]);
    const cancelResult = results.find((result) => result.operation === "cancel");
    const claimResult = results.find((result) => result.operation === "claim");

    expect(cancelResult).toBeDefined();
    expect(claimResult).toBeDefined();
    expect(cancelResult?.changed).not.toBe(claimResult?.changed);

    const stored = getJob(fileDatabase.db, job.id);
    if (cancelResult?.changed === true) {
      expect(claimResult?.changed).toBe(false);
      expect(claimResult?.jobId).toBeNull();
      expect(cancelResult.status).toBe("cancelled");
      expect(stored).toMatchObject({
        status: "cancelled",
        finishedAt: expect.any(Number),
      });
    } else {
      expect(claimResult?.changed).toBe(true);
      expect(claimResult?.jobId).toBe(job.id);
      expect(cancelResult?.status).toBe("running");
      expect(stored).toMatchObject({
        status: "running",
        finishedAt: null,
      });
      expect(finishJob(fileDatabase.db, job.id, { status: "cancelled", finishedAt: 2 })).toBe(true);
    }
  }, 30_000);

  it("resolves finish-versus-cancel-request under real process contention", async () => {
    const fileDatabase = createTestFileDb();
    fileDb = fileDatabase;
    const target = server(fileDatabase.db, "finish-cancel");
    const job = enqueueJob(fileDatabase.db, { kind: "check", serverId: target.id }).job;
    expect(claimNextJob(fileDatabase.db, { activeServers: new Set(), now: 1 })?.id).toBe(job.id);

    const results = await runQueueWorkers(fileDatabase.filename, [
      { operation: "finish-succeeded", jobId: job.id },
      { operation: "request-cancel", jobId: job.id },
    ]);
    const finishResult = results.find((result) => result.operation === "finish-succeeded");
    const cancelResult = results.find((result) => result.operation === "request-cancel");

    expect(finishResult).toBeDefined();
    expect(cancelResult).toBeDefined();
    expect(finishResult?.changed).not.toBe(cancelResult?.changed);

    const stored = getJob(fileDatabase.db, job.id);
    if (finishResult?.changed === true) {
      expect(cancelResult?.changed).toBe(false);
      expect(cancelResult?.status).toBe("succeeded");
      expect(stored).toMatchObject({
        status: "succeeded",
        cancelRequestedAt: null,
      });
    } else {
      expect(cancelResult?.changed).toBe(true);
      expect(cancelResult?.status).toBe("running");
      expect(cancelResult?.cancelRequestedAt).toEqual(expect.any(Number));
      expect(finishResult?.status).toBe("running");
      expect(stored).toMatchObject({
        status: "running",
        cancelRequestedAt: expect.any(Number),
      });

      // All race assertions above run before cooperative cleanup. If any fail,
      // this completion is never executed and cannot mask the assertion.
      expect(finishJob(fileDatabase.db, job.id, { status: "cancelled", finishedAt: 2 })).toBe(true);
      expect(getJob(fileDatabase.db, job.id)).toMatchObject({
        status: "cancelled",
        cancelRequestedAt: expect.any(Number),
      });
    }
  }, 30_000);

  it("resolves cancel-versus-claim races without resurrecting cancelled jobs", () => {
    const database = db();
    const target = server(database);

    const cancelledFirst = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    expect(cancelQueuedJob(database, cancelledFirst.id, 1)).toBe(true);
    expect(claimNextJob(database, { activeServers: new Set(), now: 2 })).toBeNull();
    expect(getJob(database, cancelledFirst.id)).toMatchObject({
      status: "cancelled",
      finishedAt: 1,
    });

    const claimedFirst = enqueueJob(database, { kind: "check", serverId: target.id }).job;
    expect(claimNextJob(database, { activeServers: new Set(), now: 3 })?.id).toBe(claimedFirst.id);
    expect(cancelQueuedJob(database, claimedFirst.id, 4)).toBe(false);
    expect(getJob(database, claimedFirst.id)?.status).toBe("running");
  });

  it("does not let a late success overwrite a requested cancellation", () => {
    const database = db();
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;

    expect(claimNextJob(database, { activeServers: new Set(), now: 1 })?.id).toBe(job.id);
    expect(requestRunningCancellation(database, job.id, 2)).toBe(true);
    expect(requestRunningCancellation(database, job.id, 3)).toBe(true);
    expect(getJob(database, job.id)?.cancelRequestedAt).toBe(2);

    expect(finishJob(database, job.id, { status: "succeeded", finishedAt: 4 })).toBe(false);
    expect(getJob(database, job.id)).toMatchObject({
      status: "running",
      cancelRequestedAt: 2,
      finishedAt: null,
    });

    expect(finishJob(database, job.id, { status: "cancelled", finishedAt: 5 })).toBe(true);
    expect(getJob(database, job.id)?.status).toBe("cancelled");
    expect(requestRunningCancellation(database, job.id, 6)).toBe(false);
  });

  it("rejects running apply cancellation but allows queued apply cancellation", () => {
    const database = db();
    const applyServer = server(database, "apply-server");
    const aptServer = server(database, "apt-server");
    const demo = service(database, applyServer.id);

    const apply = enqueueJob(database, {
      kind: "apply",
      serverId: applyServer.id,
      serviceId: demo.id,
      payload: applyPayload(demo),
    }).job;
    expect(cancelQueuedJob(database, apply.id, 1)).toBe(true);
    expect(getJob(database, apply.id)?.status).toBe("cancelled");

    const runningApply = enqueueJob(database, {
      kind: "apply",
      serverId: applyServer.id,
      serviceId: demo.id,
      payload: applyPayload(demo),
    }).job;
    expect(claimNextJob(database, { activeServers: new Set(), now: 2 })?.id).toBe(runningApply.id);
    expect(() => requestRunningCancellation(database, runningApply.id, 3)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_CANCELLABLE" }),
    );
    expect(cancelQueuedJob(database, runningApply.id, 4)).toBe(false);

    const apt = enqueueJob(database, {
      kind: "apt_apply",
      serverId: aptServer.id,
      payload: aptPayload,
    }).job;
    expect(claimNextJob(database, { activeServers: new Set(), now: 5 })?.id).toBe(apt.id);
    expect(() => requestRunningCancellation(database, apt.id, 6)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_CANCELLABLE" }),
    );
    expect(getJob(database, apt.id)?.status).toBe("running");
  });

  it("recovers only running jobs and never completes them afterwards", () => {
    const database = db();
    const first = server(database, "run-one");
    const second = server(database, "run-two");
    const queuedServer = server(database, "queued");

    const firstJob = enqueueJob(database, { kind: "check", serverId: first.id }).job;
    const secondJob = enqueueJob(database, { kind: "check", serverId: second.id }).job;
    const queuedJob = enqueueJob(database, { kind: "check", serverId: queuedServer.id }).job;
    expect(claimNextJob(database, { activeServers: new Set(), now: 1 })?.id).toBe(firstJob.id);
    expect(claimNextJob(database, { activeServers: new Set(), now: 2 })?.id).toBe(secondJob.id);

    expect(countRunningJobs(database)).toBe(2);
    expect(recoverRunningJobs(database, 3)).toBe(2);
    expect(recoverRunningJobs(database, 4)).toBe(0);
    expect(getJob(database, firstJob.id)).toMatchObject({
      status: "interrupted",
      finishedAt: 3,
    });
    expect(getJob(database, secondJob.id)?.status).toBe("interrupted");
    expect(getJob(database, queuedJob.id)?.status).toBe("queued");
    expect(finishJob(database, firstJob.id, { status: "succeeded", finishedAt: 5 })).toBe(false);
    expect(countRunningJobs(database)).toBe(0);
  });

  it("reports active jobs for services and servers", () => {
    const database = db();
    const target = server(database);
    const demo = service(database, target.id);

    expect(hasActiveJobForServer(database, target.id)).toBe(false);
    expect(hasActiveJobForService(database, demo.id)).toBe(false);

    const job = enqueueJob(database, {
      kind: "check",
      serverId: target.id,
      serviceId: demo.id,
    }).job;
    expect(hasActiveJobForServer(database, target.id)).toBe(true);
    expect(hasActiveJobForService(database, demo.id)).toBe(true);

    claimNextJob(database, { activeServers: new Set(), now: 1 });
    expect(hasActiveJobForServer(database, target.id)).toBe(true);
    expect(hasActiveJobForService(database, demo.id)).toBe(true);

    finishJob(database, job.id, { status: "succeeded", finishedAt: 2 });
    expect(hasActiveJobForServer(database, target.id)).toBe(false);
    expect(hasActiveJobForService(database, demo.id)).toBe(false);
  });

  it("validates finish statuses and unknown cancellation targets", () => {
    const database = db();
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;

    expect(() => finishJob(database, job.id, { status: "queued" as never, finishedAt: 1 })).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    expect(finishJob(database, "missing", { status: "failed", finishedAt: 1 })).toBe(false);
    expect(cancelQueuedJob(database, "missing", 1)).toBe(false);
    expect(requestRunningCancellation(database, "missing", 1)).toBe(false);
    expect(requestRunningCancellation(database, job.id, 1)).toBe(false);
  });
});

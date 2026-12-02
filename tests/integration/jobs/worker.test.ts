import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../helpers/db";
import type { Database } from "@/lib/db";
import { getJob, enqueueJob, requestRunningCancellation } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { hashCommandPlan, type CommandPlan } from "@/lib/domain/command-plan";
import type { Service } from "@/lib/domain/service";
import type { JobDeps } from "@/lib/jobs/execute";
import { JobWorker, type JobRun } from "@/lib/jobs/worker";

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

class FakeRuns {
  readonly started: string[] = [];
  readonly aborted: string[] = [];
  private readonly pending = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();

  readonly run: JobRun = (job, context) => {
    this.started.push(job.id);

    return new Promise<void>((resolve, reject) => {
      this.pending.set(job.id, { resolve, reject });
      context.signal.addEventListener("abort", () => {
        this.aborted.push(job.id);
        resolve();
      });
    }).finally(() => {
      this.pending.delete(job.id);
    });
  };

  runningJobs(): string[] {
    return [...this.pending.keys()];
  }

  finishFirst(): void {
    const first = this.pending.entries().next();
    if (!first.done) {
      first.value[1].resolve();
      this.pending.delete(first.value[0]);
    }
  }

  finish(jobId: string): void {
    this.pending.get(jobId)?.resolve();
    this.pending.delete(jobId);
  }
}

describe("JobWorker", () => {
  const databases: Database[] = [];
  let hostCounter = 0;

  afterEach(() => {
    for (const db of databases.splice(0)) {
      db.$client.close();
    }
  });

  function db(): Database {
    const database = createTestDb();
    databases.push(database);
    return database;
  }

  function server(database: Database, name = "server") {
    hostCounter += 1;
    return createServer(database, {
      name,
      host: `203.0.113.${hostCounter}`,
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:" + "b".repeat(43),
    });
  }

  function service(database: Database, serverId: string, identifier: string): Service {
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
          buildServices: [],
        },
      },
      NOW,
    ).service;
  }

  function applyPayload(serviceRow: Service) {
    return {
      serviceUpdatedAt: serviceRow.updatedAt,
      configSnapshot: serviceRow.config,
      commandPlan: PLAN,
      commandPlanHash: hashCommandPlan(PLAN),
    };
  }

  function deps(database: Database): JobDeps {
    return {
      db: database,
      connect: async () => {
        throw new Error("Unexpected connect in worker test");
      },
      scanServer: async () => {
        throw new Error("Unexpected scan in worker test");
      },
      strategyFor: () => {
        throw new Error("Unexpected strategy in worker test");
      },
    };
  }

  function worker(database: Database, runs: FakeRuns, globalConcurrency: number): JobWorker {
    return new JobWorker({
      db: database,
      deps: deps(database),
      settings: { globalConcurrency },
      run: runs.run,
      now: () => NOW,
    });
  }

  it("honours the global concurrency limit across servers", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 2);
    const servers = [server(database, "one"), server(database, "two"), server(database, "three")];
    const jobs = servers.map((row) => enqueueJob(database, { kind: "scan", serverId: row.id }).job);

    await jobWorker.tick();

    expect(runs.started).toHaveLength(2);
    expect(runs.runningJobs()).toHaveLength(2);
    expect(jobs.filter((job) => getJob(database, job.id)?.status === "running")).toHaveLength(2);
    expect(jobs.filter((job) => getJob(database, job.id)?.status === "queued")).toHaveLength(1);

    const first = runs.started[0] as string;
    runs.finishFirst();
    await jobWorker.waitForJob(first);
    await jobWorker.tick();

    expect(runs.started).toHaveLength(3);
    expect(runs.runningJobs()).toHaveLength(2);

    for (const jobId of runs.runningJobs()) {
      runs.finish(jobId);
    }
    await jobWorker.waitForIdle();
  });

  it("serializes two queued jobs of the same server at claim time", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 3);
    const target = server(database, "same-server");
    const firstService = service(database, target.id, "first");
    const secondService = service(database, target.id, "second");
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

    await jobWorker.tick();

    expect(runs.started).toHaveLength(1);
    expect(runs.runningJobs()).toHaveLength(1);
    expect(getJob(database, first.id)?.status).toBe("running");
    expect(getJob(database, second.id)?.status).toBe("queued");

    runs.finishFirst();
    await jobWorker.waitForIdle();
    await jobWorker.tick();

    expect(runs.started).toHaveLength(2);
    expect(runs.runningJobs()).toHaveLength(1);
    expect(runs.started[0]).toBe(first.id);
    expect(runs.started[1]).toBe(second.id);

    runs.finish(second.id);
    await jobWorker.waitForIdle();
  });

  it("cancels a running read-only job and never accepts a late success", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 1);
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;

    await jobWorker.tick();
    expect(getJob(database, job.id)?.status).toBe("running");

    expect(jobWorker.cancel(job.id)).toBe(true);
    // Simulate the executor resolving successfully after cancellation.
    runs.finish(job.id);
    await jobWorker.waitForIdle();

    expect(runs.aborted).toEqual([job.id]);
    expect(getJob(database, job.id)).toMatchObject({
      status: "cancelled",
      cancelRequestedAt: NOW,
      finishedAt: NOW,
    });
  });

  it("aborts an active read-only job when cancelRequestedAt is set by the repository", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 1);
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;

    await jobWorker.tick();
    expect(requestRunningCancellation(database, job.id, NOW)).toBe(true);

    // The 1-second tick polls cancellation requests; tick() makes it deterministic.
    await jobWorker.tick();
    await jobWorker.waitForJob(job.id);

    expect(runs.aborted).toEqual([job.id]);
    expect(getJob(database, job.id)).toMatchObject({
      status: "cancelled",
      cancelRequestedAt: NOW,
    });
  });

  it("persists a structured partial server-wide check result as succeeded", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = new JobWorker({
      db: database,
      deps: deps(database),
      settings: { globalConcurrency: 1 },
      now: () => NOW,
      run: async (job) => {
        runs.started.push(job.id);
        return {
          partial: true,
          items: [
            { serviceId: "one", status: "ok" },
            { serviceId: "two", status: "error", errorCode: "COMMAND_FAILED" },
          ],
          counts: { total: 2, succeeded: 1, failed: 1 },
        };
      },
    });
    const target = server(database);
    const job = enqueueJob(database, { kind: "check", serverId: target.id }).job;

    await jobWorker.tick();
    await jobWorker.waitForJob(job.id);

    const stored = getJob(database, job.id);
    expect(stored?.status).toBe("succeeded");
    expect(JSON.parse(stored?.result ?? "{}")).toMatchObject({
      partial: true,
      counts: { total: 2, succeeded: 1, failed: 1 },
    });
    expect(stored?.result).toContain("COMMAND_FAILED");
  });

  it("cancels a queued apply but rejects cancelling a running apply", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 1);
    const target = server(database);
    const demo = service(database, target.id, "demo");

    const queued = enqueueJob(database, {
      kind: "apply",
      serverId: target.id,
      serviceId: demo.id,
      payload: applyPayload(demo),
    }).job;
    expect(jobWorker.cancel(queued.id)).toBe(true);
    expect(getJob(database, queued.id)?.status).toBe("cancelled");

    const running = enqueueJob(database, {
      kind: "apply",
      serverId: target.id,
      serviceId: demo.id,
      payload: applyPayload(demo),
    }).job;
    await jobWorker.tick();
    expect(getJob(database, running.id)?.status).toBe("running");

    expect(() => jobWorker.cancel(running.id)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_CANCELLABLE" }),
    );
    expect(getJob(database, running.id)).toMatchObject({
      status: "running",
      cancelRequestedAt: null,
    });

    runs.finish(running.id);
    await jobWorker.waitForIdle();
  });

  it("survives a rejected background tick and keeps the worker usable", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 1);
    const tickOnce = vi
      .spyOn(jobWorker as unknown as { tickOnce: () => Promise<void> }, "tickOnce")
      .mockRejectedValueOnce(new Error("database busy"));

    jobWorker.start();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(tickOnce).toHaveBeenCalled();
    await jobWorker.stop();
  });

  it("does not tick or start jobs until tick is called and stops cleanly", async () => {
    const database = db();
    const runs = new FakeRuns();
    const jobWorker = worker(database, runs, 1);
    const target = server(database);
    enqueueJob(database, { kind: "scan", serverId: target.id });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runs.started).toHaveLength(0);

    jobWorker.start();
    await jobWorker.stop();
    expect(runs.runningJobs()).toHaveLength(0);
  });
});

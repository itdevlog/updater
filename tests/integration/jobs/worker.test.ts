import { describe, expect, it } from "vitest";

import { createJob, getJob } from "@/lib/db/repositories/jobs";
import { getJobLogText } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { UpdaterError } from "@/lib/errors";
import { JobLogBus, type JobLogEvent } from "@/lib/jobs/bus";
import type { JobDeps } from "@/lib/jobs/execute";
import { JobWorker } from "@/lib/jobs/worker";

import { createTestDb } from "../../helpers/db";
import { FakeExecutor } from "../../helpers/fake-executor";

function createServerFor(db: ReturnType<typeof createTestDb>, index: number) {
  return createServer(db, {
    name: `server-${index}`,
    host: `198.51.100.${index + 1}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

function makeDeps(db: ReturnType<typeof createTestDb>): JobDeps {
  return {
    db,
    connect: async () => ({ executor: new FakeExecutor() }),
    scanServer: async () => ({
      candidates: [],
      warnings: [],
      environment: {
        os: null,
        dockerVersion: null,
        composeVersion: null,
        systemdAvailable: false,
        aptAvailable: false,
      },
    }),
    strategyFor: () => {
      throw new Error("strategyFor should not be called");
    },
    settings: DEFAULT_SETTINGS,
    now: () => 1_000,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function abortableRun(_job: unknown, _log: unknown, signal: AbortSignal): Promise<void> {
  return new Promise<void>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

describe("JobWorker scheduling", () => {
  it("respects the global concurrency limit", async () => {
    const db = createTestDb();
    const first = createServerFor(db, 0);
    const second = createServerFor(db, 1);
    const a = createJob(db, { kind: "check", serverId: first.id });
    const b = createJob(db, { kind: "check", serverId: second.id });

    const gate = deferred();
    const started: string[] = [];
    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      run: async (job) => {
        started.push(job.id);
        await gate.promise;
      },
    });

    expect(worker.tick()).toBe(1);
    expect(started).toEqual([a.id]);
    expect(getJob(db, a.id)?.status).toBe("running");

    // The limit is reached and the other server's job stays queued.
    expect(worker.tick()).toBe(0);
    expect(getJob(db, b.id)?.status).toBe("queued");

    gate.resolve();
    await worker.waitForIdle();
    expect(getJob(db, a.id)?.status).toBe("succeeded");

    expect(worker.tick()).toBe(1);
    expect(started).toEqual([a.id, b.id]);
    await worker.waitForIdle();
    expect(getJob(db, b.id)?.status).toBe("succeeded");
  });

  it("re-evaluates the live settings provider when concurrency changes", async () => {
    const db = createTestDb();
    const first = createServerFor(db, 0);
    const second = createServerFor(db, 1);
    const a = createJob(db, { kind: "check", serverId: first.id });
    const b = createJob(db, { kind: "check", serverId: second.id });

    const gate = deferred();
    const started: string[] = [];
    let current = { globalConcurrency: 1 };
    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: () => current,
      run: async (job) => {
        started.push(job.id);
        await gate.promise;
      },
    });

    expect(worker.tick()).toBe(1);
    expect(started).toEqual([a.id]);

    current = { globalConcurrency: 2 };
    expect(worker.tick()).toBe(1);
    expect(started).toEqual([a.id, b.id]);

    gate.resolve();
    await worker.waitForIdle();
  });

  it("uses the live log limit for each claimed job", async () => {
    const db = createTestDb();
    const first = createServerFor(db, 0);
    const second = createServerFor(db, 1);
    const a = createJob(db, { kind: "check", serverId: first.id });
    const b = createJob(db, { kind: "check", serverId: second.id });

    let current = { globalConcurrency: 1, logMaxBytes: 100 };
    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: () => current,
      run: async (_job, log) => {
        log.stdout("x".repeat(500));
      },
    });

    worker.tick();
    await worker.waitForIdle();
    expect(getJobLogText(db, a.id)).toContain("[log truncated]");

    current = { globalConcurrency: 1, logMaxBytes: 5_000 };
    worker.tick();
    await worker.waitForIdle();
    expect(getJobLogText(db, b.id)).not.toContain("[log truncated]");
  });

  it("never runs two jobs for the same server at once", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const a = createJob(db, { kind: "check", serverId: server.id });
    const b = createJob(db, { kind: "scan", serverId: server.id });

    const gate = deferred();
    const started: string[] = [];
    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 4 },
      run: async (job) => {
        started.push(job.id);
        await gate.promise;
      },
    });

    expect(worker.tick()).toBe(1);
    expect(started).toEqual([a.id]);
    expect(worker.tick()).toBe(0);
    expect(getJob(db, b.id)?.status).toBe("queued");

    gate.resolve();
    await worker.waitForIdle();
    expect(worker.tick()).toBe(1);
    expect(started).toEqual([a.id, b.id]);
    await worker.waitForIdle();
  });

  it("writes logs and publishes an end event when a job finishes", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });
    const bus = new JobLogBus();
    const events: JobLogEvent[] = [];
    bus.subscribe(job.id, (event) => events.push(event));

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      bus,
      run: async (_job, log) => {
        log.system("working");
      },
    });

    worker.tick();
    await worker.waitForIdle();

    expect(getJobLogText(db, job.id)).toContain("[system] working");
    expect(events.some((event) => event.type === "end")).toBe(true);
    expect(getJob(db, job.id)?.status).toBe("succeeded");
  });

  it("keeps a check job succeeded when a per-service strategy fails", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const service = upsertDiscoveredService(
      db,
      server.id,
      {
        type: "systemd",
        name: "demo.service",
        identifier: "demo.service",
        path: null,
        config: { unit: "demo.service", repoPath: null, updateCommand: null },
      },
      500,
    ).service;
    setServiceState(db, service.id, "enabled");
    const job = createJob(db, { kind: "check", serverId: server.id });
    const deps = makeDeps(db);
    deps.strategyFor = () => ({
      type: "systemd",
      check: async () => {
        throw new UpdaterError("COMMAND_FAILED", "unit exploded");
      },
      apply: async () => ({ success: false, details: {} }),
      preview: () => [],
    });

    const worker = new JobWorker({
      db,
      deps,
      settings: { globalConcurrency: 1 },
    });

    worker.tick();
    await worker.waitForIdle();

    expect(getJob(db, job.id)?.status).toBe("succeeded");
    expect(getService(db, service.id)).toMatchObject({
      status: "error",
      lastCheckedAt: 1_000,
      lastError: "unit exploded",
    });
  });

  it("does not let a throwing subscriber affect the job or leak an unhandled rejection", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });
    const bus = new JobLogBus();
    const received: JobLogEvent[] = [];

    bus.subscribe(job.id, () => {
      throw new Error("SSE controller closed");
    });
    bus.subscribe(job.id, (event) => received.push(event));

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const worker = new JobWorker({
        db,
        deps: makeDeps(db),
        settings: { globalConcurrency: 1 },
        bus,
        run: async (_job, log) => {
          log.system("working");
        },
      });

      worker.tick();
      await worker.waitForIdle();
      // Let Node emit unhandledRejection for any promise that escaped.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }

    expect(getJob(db, job.id)?.status).toBe("succeeded");
    expect(received.some((event) => event.type === "log")).toBe(true);
    expect(received.some((event) => event.type === "end")).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("maps strategy errors to failed jobs", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      run: async () => {
        throw new UpdaterError("COMMAND_FAILED", "cosmic rays");
      },
    });

    worker.tick();
    await worker.waitForIdle();

    expect(getJob(db, job.id)).toMatchObject({
      status: "failed",
      errorCode: "COMMAND_FAILED",
      errorMessage: "cosmic rays",
    });
  });

  it("cancels a running scan and records the cancelled status", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      run: abortableRun,
    });

    worker.tick();
    expect(worker.cancel(job.id)).toBe(true);
    await worker.waitForIdle();

    expect(getJob(db, job.id)?.status).toBe("cancelled");
    expect(getJob(db, job.id)?.errorCode).toBeNull();
  });

  it("cancels a still-queued job without starting it", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "check", serverId: server.id });

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      run: async () => undefined,
    });

    expect(worker.cancel(job.id)).toBe(true);
    expect(getJob(db, job.id)?.status).toBe("cancelled");
    expect(worker.tick()).toBe(0);
  });

  it("refuses to cancel apply jobs", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "apply", serverId: server.id });

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      run: async () => undefined,
    });

    expect(() => worker.cancel(job.id)).toThrowError(
      expect.objectContaining({ code: "JOB_NOT_CANCELLABLE" }),
    );
  });

  it("times a job out with COMMAND_TIMEOUT", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      timeouts: { scan: 5 },
      run: abortableRun,
    });

    worker.tick();
    await worker.waitForIdle();

    expect(getJob(db, job.id)).toMatchObject({
      status: "failed",
      errorCode: "COMMAND_TIMEOUT",
    });
  });

  it("stops the loop and marks in-flight jobs interrupted", async () => {
    const db = createTestDb();
    const server = createServerFor(db, 0);
    const job = createJob(db, { kind: "scan", serverId: server.id });

    const worker = new JobWorker({
      db,
      deps: makeDeps(db),
      settings: { globalConcurrency: 1 },
      intervalMs: 50,
      run: abortableRun,
    });

    worker.start();
    expect(worker.isRunning()).toBe(true);
    await worker.stop();

    expect(worker.isRunning()).toBe(false);
    expect(getJob(db, job.id)?.status).toBe("interrupted");
    expect(worker.tick()).toBe(0);
  });
});

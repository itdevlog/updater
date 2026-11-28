import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  db: null as unknown,
  runtime: null as unknown,
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

vi.mock("@/lib/runtime", () => ({
  getRuntime: () => state.runtime,
}));

import { POST as CANCEL_JOB } from "@/app/api/jobs/[id]/cancel/route";
import { POST as RETRY_JOB } from "@/app/api/jobs/[id]/retry/route";
import type { Database } from "@/lib/db/client";
import { createJob, finishJob, getJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { jobs } from "@/lib/db/schema";
import { JobLogBus } from "@/lib/jobs/bus";
import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";

interface WorkerMock {
  cancel: ReturnType<typeof vi.fn>;
}

interface RuntimeMock {
  bus: JobLogBus;
  worker: WorkerMock;
}

function db(): Database {
  return state.db as Database;
}

function runtime(): RuntimeMock {
  return state.runtime as RuntimeMock;
}

function context(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function createRequest(
  url: string,
  options: { method?: string; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = { host: "updater.local" };
  if (options.origin !== null) {
    headers.origin = options.origin ?? ORIGIN;
  }
  return new Request(`${ORIGIN}${url}`, {
    method: options.method ?? "POST",
    headers,
  });
}

function createTestServer(index = 0) {
  return createServer(db(), {
    name: `job-actions-${index}`,
    host: `192.0.2.${20 + index}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

function setRunning(jobId: string): void {
  db().update(jobs).set({ status: "running", startedAt: 1_000 }).where(eq(jobs.id, jobId)).run();
}

async function readErrorCode(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code ?? "";
}

beforeEach(() => {
  state.db = createTestDb();
  state.runtime = {
    bus: new JobLogBus(),
    worker: { cancel: vi.fn(() => true) },
  };
});

describe("POST /api/jobs/[id]/cancel", () => {
  it("cancels a queued scan job and publishes end", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "scan", serverId: server.id });
    const ends: string[] = [];
    runtime().bus.subscribe(job.id, (event) => {
      if (event.type === "end") {
        ends.push(job.id);
      }
    });

    const response = await CANCEL_JOB(createRequest(`/api/jobs/${job.id}/cancel`), context(job.id));
    const body = (await response.json()) as { job: { status: string; finishedAt: number | null } };

    expect(response.status).toBe(200);
    expect(body.job.status).toBe("cancelled");
    expect(body.job.finishedAt).not.toBeNull();
    expect(ends).toEqual([job.id]);
    expect(runtime().worker.cancel).not.toHaveBeenCalled();
  });

  it("rejects apply jobs with JOB_NOT_CANCELLABLE even when running", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "apply", serverId: server.id });
    setRunning(job.id);

    const response = await CANCEL_JOB(createRequest(`/api/jobs/${job.id}/cancel`), context(job.id));

    expect(response.status).toBe(409);
    expect(await readErrorCode(response)).toBe("JOB_NOT_CANCELLABLE");
    expect(runtime().worker.cancel).not.toHaveBeenCalled();
  });

  it("rejects jobs that are already finished", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "check", serverId: server.id });
    finishJob(db(), job.id, { status: "failed", finishedAt: 2_000 });

    const response = await CANCEL_JOB(createRequest(`/api/jobs/${job.id}/cancel`), context(job.id));

    expect(response.status).toBe(409);
    expect(await readErrorCode(response)).toBe("JOB_NOT_CANCELLABLE");
  });

  it("delegates a running job to the worker", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "check", serverId: server.id });
    setRunning(job.id);

    const response = await CANCEL_JOB(createRequest(`/api/jobs/${job.id}/cancel`), context(job.id));

    expect(response.status).toBe(200);
    expect(runtime().worker.cancel).toHaveBeenCalledWith(job.id);
  });

  it("returns 503 for a running job when no runtime is active", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "scan", serverId: server.id });
    setRunning(job.id);
    state.runtime = undefined;

    const response = await CANCEL_JOB(createRequest(`/api/jobs/${job.id}/cancel`), context(job.id));

    expect(response.status).toBe(503);
  });

  it("rejects cross-origin requests and unknown jobs", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "scan", serverId: server.id });

    const crossOrigin = await CANCEL_JOB(
      createRequest(`/api/jobs/${job.id}/cancel`, { origin: "http://evil.example" }),
      context(job.id),
    );
    expect(crossOrigin.status).toBe(403);
    expect(getJob(db(), job.id)?.status).toBe("queued");

    const missing = await CANCEL_JOB(createRequest("/api/jobs/missing/cancel"), context("missing"));
    expect(missing.status).toBe(404);
  });
});

describe("POST /api/jobs/[id]/retry", () => {
  it("creates a fresh job without the original batch id", async () => {
    const server = createTestServer();
    const service = upsertDiscoveredService(
      db(),
      server.id,
      {
        type: "systemd",
        name: "demo.service",
        identifier: "demo.service",
        path: null,
        config: { unit: "demo.service", repoPath: null, updateCommand: null },
      },
      1_000,
    ).service;
    const original = createJob(db(), {
      kind: "check",
      serverId: server.id,
      serviceId: service.id,
      batchId: "batch-original",
    });
    finishJob(db(), original.id, {
      status: "failed",
      errorCode: "COMMAND_FAILED",
      finishedAt: 2_000,
    });

    const response = await RETRY_JOB(
      createRequest(`/api/jobs/${original.id}/retry`),
      context(original.id),
    );
    const body = (await response.json()) as {
      job: {
        id: string;
        kind: string;
        serverId: string;
        serviceId: string | null;
        batchId: string | null;
        status: string;
      };
    };

    expect(response.status).toBe(202);
    expect(body.job.id).not.toBe(original.id);
    expect(body.job).toMatchObject({
      kind: "check",
      serverId: server.id,
      serviceId: service.id,
      batchId: null,
      status: "queued",
    });
  });

  it("retries interrupted and cancelled jobs", async () => {
    for (const [index, status] of (["interrupted", "cancelled"] as const).entries()) {
      const server = createTestServer(index);
      const original = createJob(db(), { kind: "scan", serverId: server.id });
      finishJob(db(), original.id, { status, finishedAt: 2_000 });

      const response = await RETRY_JOB(
        createRequest(`/api/jobs/${original.id}/retry`),
        context(original.id),
      );
      expect(response.status).toBe(202);
    }
  });

  it("rejects a retry while the same kind/server/service is active", async () => {
    const server = createTestServer();
    const service = upsertDiscoveredService(
      db(),
      server.id,
      {
        type: "systemd",
        name: "demo.service",
        identifier: "demo.service",
        path: null,
        config: { unit: "demo.service", repoPath: null, updateCommand: null },
      },
      1_000,
    ).service;
    const original = createJob(db(), {
      kind: "check",
      serverId: server.id,
      serviceId: service.id,
    });
    finishJob(db(), original.id, { status: "failed", finishedAt: 2_000 });
    createJob(db(), { kind: "check", serverId: server.id, serviceId: service.id });

    const response = await RETRY_JOB(
      createRequest(`/api/jobs/${original.id}/retry`),
      context(original.id),
    );

    expect(response.status).toBe(409);
    expect(await readErrorCode(response)).toBe("VALIDATION_ERROR");
    expect(getJob(db(), original.id)?.status).toBe("failed");
  });

  it("rejects active and succeeded jobs", async () => {
    const server = createTestServer();
    const queued = createJob(db(), { kind: "scan", serverId: server.id });

    const active = await RETRY_JOB(
      createRequest(`/api/jobs/${queued.id}/retry`),
      context(queued.id),
    );
    expect(active.status).toBe(409);

    const succeeded = createJob(db(), { kind: "scan", serverId: server.id });
    finishJob(db(), succeeded.id, { status: "succeeded", finishedAt: 2_000 });
    const succeededResponse = await RETRY_JOB(
      createRequest(`/api/jobs/${succeeded.id}/retry`),
      context(succeeded.id),
    );
    expect(succeededResponse.status).toBe(409);
  });

  it("returns 404 for an unknown job and rejects cross-origin requests", async () => {
    const missing = await RETRY_JOB(createRequest("/api/jobs/missing/retry"), context("missing"));
    expect(missing.status).toBe(404);

    const server = createTestServer();
    const job = createJob(db(), { kind: "scan", serverId: server.id });
    finishJob(db(), job.id, { status: "failed", finishedAt: 2_000 });
    const crossOrigin = await RETRY_JOB(
      createRequest(`/api/jobs/${job.id}/retry`, { origin: "http://evil.example" }),
      context(job.id),
    );
    expect(crossOrigin.status).toBe(403);
  });
});

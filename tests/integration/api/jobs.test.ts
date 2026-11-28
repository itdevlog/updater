import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { GET as LIST_JOBS } from "@/app/api/jobs/route";
import { GET as GET_JOB } from "@/app/api/jobs/[id]/route";
import { POST as CHECK_SERVER } from "@/app/api/servers/[id]/check/route";
import { POST as SCAN_SERVER } from "@/app/api/servers/[id]/scan/route";
import type { Database } from "@/lib/db/client";
import { createBatch, createJob, finishJob, listJobs } from "@/lib/db/repositories/jobs";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";

const originalEnv = {
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  SESSION_SECRET: process.env.SESSION_SECRET,
  KEYS_DIR: process.env.KEYS_DIR,
};

function restoreEnv(key: keyof typeof originalEnv): void {
  const value = originalEnv[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function createRequest(
  url: string,
  body?: unknown,
  options: { method?: string; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = { host: "updater.local" };
  if (options.origin !== null) {
    headers.origin = options.origin ?? ORIGIN;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return new Request(`${ORIGIN}${url}`, {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function context(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function db(): Database {
  return state.db as Database;
}

function createTestServer(index = 0) {
  return createServer(db(), {
    name: `server-${index}`,
    host: `192.0.2.${index + 10}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

function createTestService(serverId: string, identifier = "demo.service") {
  return upsertDiscoveredService(
    db(),
    serverId,
    {
      type: "systemd",
      name: identifier,
      identifier,
      path: null,
      config: { unit: identifier, repoPath: null, updateCommand: null },
    },
    1_000,
  ).service;
}

interface JobListBody {
  jobs: Array<{ id: string; kind: string; status: string; serverId: string }>;
  total: number;
  limit: number;
  offset: number;
}

beforeEach(() => {
  state.db = createTestDb();
  process.env.ADMIN_PASSWORD = "123456789012";
  process.env.SESSION_SECRET = "s".repeat(32);
  process.env.KEYS_DIR = "/tmp/updater-api-keys";
});

afterAll(() => {
  restoreEnv("ADMIN_PASSWORD");
  restoreEnv("SESSION_SECRET");
  restoreEnv("KEYS_DIR");
});

describe("GET /api/jobs", () => {
  it("filters by status, kind, serverId, and batchId", async () => {
    const first = createTestServer(0);
    const second = createTestServer(1);

    const queuedScan = createJob(db(), { kind: "scan", serverId: first.id });
    const succeededCheck = createJob(db(), { kind: "check", serverId: first.id });
    finishJob(db(), succeededCheck.id, { status: "succeeded", finishedAt: 2_000 });
    const failedCheck = createJob(db(), { kind: "check", serverId: second.id });
    finishJob(db(), failedCheck.id, { status: "failed", finishedAt: 2_000 });
    const batch = createBatch(db(), [
      { kind: "apply", serverId: first.id },
      { kind: "apply", serverId: second.id },
    ]);

    const byStatus = await LIST_JOBS(createRequest("/api/jobs?status=failed"));
    const statusBody = (await byStatus.json()) as JobListBody;
    expect(byStatus.status).toBe(200);
    expect(statusBody.jobs.map((job) => job.id)).toEqual([failedCheck.id]);

    const byKind = await LIST_JOBS(createRequest("/api/jobs?kind=scan"));
    expect(((await byKind.json()) as JobListBody).jobs.map((job) => job.id)).toEqual([
      queuedScan.id,
    ]);

    const byServer = await LIST_JOBS(createRequest(`/api/jobs?serverId=${first.id}`));
    expect(((await byServer.json()) as JobListBody).jobs.map((job) => job.id)).toEqual(
      expect.arrayContaining([queuedScan.id, succeededCheck.id, batch.jobs[0]?.id]),
    );

    const byBatch = await LIST_JOBS(createRequest(`/api/jobs?batchId=${batch.batchId}`));
    const batchBody = (await byBatch.json()) as JobListBody;
    expect(batchBody.total).toBe(2);
    expect(batchBody.jobs.map((job) => job.id)).toEqual(
      expect.arrayContaining(batch.jobs.map((job) => job.id)),
    );
  });

  it("paginates and reports the total", async () => {
    const server = createTestServer();
    const jobs = [0, 1, 2].map(() => createJob(db(), { kind: "scan", serverId: server.id }));

    const response = await LIST_JOBS(createRequest("/api/jobs?limit=1&offset=1"));
    const body = (await response.json()) as JobListBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0]?.id).toBe(jobs[1]?.id);
  });

  it("rejects unknown status and kind values", async () => {
    const byStatus = await LIST_JOBS(createRequest("/api/jobs?status=bogus"));
    expect(byStatus.status).toBe(400);

    const byKind = await LIST_JOBS(createRequest("/api/jobs?kind=bogus"));
    expect(byKind.status).toBe(400);

    const byLimit = await LIST_JOBS(createRequest("/api/jobs?limit=nope"));
    expect(byLimit.status).toBe(400);
  });
});

describe("GET /api/jobs/[id]", () => {
  it("returns one job and 404 for unknown ids", async () => {
    const server = createTestServer();
    const job = createJob(db(), { kind: "scan", serverId: server.id });

    const found = await GET_JOB(createRequest(`/api/jobs/${job.id}`), context(job.id));
    expect(found.status).toBe(200);
    expect(((await found.json()) as { job: { id: string } }).job.id).toBe(job.id);

    const missing = await GET_JOB(createRequest("/api/jobs/missing"), context("missing"));
    expect(missing.status).toBe(404);
  });
});

describe("POST /api/servers/[id]/scan", () => {
  it("creates a queued scan job", async () => {
    const server = createTestServer();

    const response = await SCAN_SERVER(
      createRequest(`/api/servers/${server.id}/scan`, {}),
      context(server.id),
    );
    const body = (await response.json()) as {
      job: { id: string; kind: string; status: string; serverId: string };
    };

    expect(response.status).toBe(202);
    expect(body.job).toMatchObject({
      kind: "scan",
      status: "queued",
      serverId: server.id,
    });
  });

  it("rejects a duplicate active job for the same server", async () => {
    const server = createTestServer();

    await SCAN_SERVER(createRequest(`/api/servers/${server.id}/scan`, {}), context(server.id));
    const duplicate = await SCAN_SERVER(
      createRequest(`/api/servers/${server.id}/scan`, {}),
      context(server.id),
    );

    expect(duplicate.status).toBe(409);
    expect(listJobs(db(), { serverId: server.id }).total).toBe(1);
  });

  it("rejects servers without a confirmed fingerprint", async () => {
    const server = createServer(db(), {
      name: "unconfirmed",
      host: "192.0.2.50",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: null,
    });

    const response = await SCAN_SERVER(
      createRequest(`/api/servers/${server.id}/scan`, {}),
      context(server.id),
    );
    const body = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(409);
    expect(body.error.code).toBe("HOST_KEY_UNCONFIRMED");
    expect(listJobs(db(), { serverId: server.id }).total).toBe(0);
  });

  it("requires same-origin requests and an existing server", async () => {
    const server = createTestServer();

    const crossOrigin = await SCAN_SERVER(
      createRequest(`/api/servers/${server.id}/scan`, {}, { origin: "http://evil.example" }),
      context(server.id),
    );
    expect(crossOrigin.status).toBe(403);
    expect(getServer(db(), server.id)).toBeDefined();

    const missing = await SCAN_SERVER(
      createRequest("/api/servers/missing/scan", {}),
      context("missing"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("POST /api/servers/[id]/check", () => {
  it("creates one server-wide check job", async () => {
    const server = createTestServer();

    const response = await CHECK_SERVER(
      createRequest(`/api/servers/${server.id}/check`, {}),
      context(server.id),
    );
    const body = (await response.json()) as {
      job: { kind: string; serviceId: string | null; status: string };
    };

    expect(response.status).toBe(202);
    expect(body.job).toMatchObject({ kind: "check", serviceId: null, status: "queued" });
  });

  it("creates a single-service check job", async () => {
    const server = createTestServer();
    const service = createTestService(server.id);

    const response = await CHECK_SERVER(
      createRequest(`/api/servers/${server.id}/check`, { serviceId: service.id }),
      context(server.id),
    );
    const body = (await response.json()) as { job: { serviceId: string | null } };

    expect(response.status).toBe(202);
    expect(body.job.serviceId).toBe(service.id);
  });

  it("avoids duplicate active jobs per server and per service", async () => {
    const server = createTestServer();
    const service = createTestService(server.id);

    await CHECK_SERVER(
      createRequest(`/api/servers/${server.id}/check`, { serviceId: service.id }),
      context(server.id),
    );

    const duplicateService = await CHECK_SERVER(
      createRequest(`/api/servers/${server.id}/check`, { serviceId: service.id }),
      context(server.id),
    );
    expect(duplicateService.status).toBe(409);

    const duplicateServer = await CHECK_SERVER(
      createRequest(`/api/servers/${server.id}/check`, {}),
      context(server.id),
    );
    expect(duplicateServer.status).toBe(409);
    expect(listJobs(db(), { serverId: server.id }).total).toBe(1);
  });

  it("rejects a service that belongs to another server", async () => {
    const first = createTestServer(0);
    const second = createTestServer(1);
    const service = createTestService(second.id);

    const response = await CHECK_SERVER(
      createRequest(`/api/servers/${first.id}/check`, { serviceId: service.id }),
      context(first.id),
    );

    expect(response.status).toBe(404);
    expect(listJobs(db(), { serverId: first.id }).total).toBe(0);
  });

  it("validates the request body", async () => {
    const server = createTestServer();

    const response = await CHECK_SERVER(
      createRequest(`/api/servers/${server.id}/check`, { serviceId: "" }),
      context(server.id),
    );

    expect(response.status).toBe(400);
  });
});

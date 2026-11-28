import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { POST as POST_BULK } from "@/app/api/services/bulk/route";
import type { Database } from "@/lib/db/client";
import { createJob, listJobs } from "@/lib/db/repositories/jobs";
import { createServer, listServers } from "@/lib/db/repositories/servers";
import { setServiceState, upsertDiscoveredService } from "@/lib/db/repositories/services";
import type { Service } from "@/lib/domain/service";
import type { ServiceCandidate, ServiceState } from "@/lib/domain/types";

import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";
const NOW = 6_000;

function db(): Database {
  return state.db as Database;
}

function createRequest(body?: unknown, options: { origin?: string | null } = {}): Request {
  const headers: Record<string, string> = { host: "updater.local" };
  if (options.origin !== null) {
    headers.origin = options.origin ?? ORIGIN;
  }
  headers["content-type"] = "application/json";

  return new Request(`${ORIGIN}/api/services/bulk`, {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function createTestServer(): ReturnType<typeof createServer> {
  return createServer(db(), {
    name: "vps-1",
    host: "192.0.2.60",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:bulk",
  });
}

function createService(
  candidate: ServiceCandidate,
  serviceState: ServiceState = "enabled",
): Service {
  const server = listServers(db())[0] ?? createTestServer();
  const service = upsertDiscoveredService(db(), server.id, candidate, NOW).service;
  return setServiceState(db(), service.id, serviceState);
}

function gitCandidate(name = "api"): ServiceCandidate {
  return {
    type: "git",
    name,
    identifier: `/srv/${name}`,
    path: `/srv/${name}`,
    config: {
      repoPath: `/srv/${name}`,
      branch: "main",
      remote: "origin",
      buildCommand: null,
      restartCommand: "sudo -n systemctl restart api.service",
      restartKind: "systemd",
      systemdUnit: "api.service",
      composeProject: null,
    },
  };
}

function composeCandidate(name = "shop"): ServiceCandidate {
  return {
    type: "compose",
    name,
    identifier: name,
    path: `/srv/${name}`,
    config: {
      projectName: name,
      configFiles: [`/srv/${name}/compose.yaml`],
      workdir: `/srv/${name}`,
      buildServices: [],
    },
  };
}

function containerCandidate(name = "web"): ServiceCandidate {
  return {
    type: "container",
    name,
    identifier: name,
    path: null,
    config: { containerName: name, image: "nginx:1.27" },
  };
}

beforeEach(() => {
  state.db = createTestDb();
});

describe("POST /api/services/bulk", () => {
  it("rejects an apply that contains a standalone container and creates no jobs", async () => {
    const container = createService(containerCandidate());

    const response = await POST_BULK(createRequest({ action: "apply", ids: [container.id] }));

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("queues one check job per service under one batch id", async () => {
    const git = createService(gitCandidate());
    const compose = createService(composeCandidate());

    const response = await POST_BULK(createRequest({ action: "check", ids: [git.id, compose.id] }));
    const body = (await response.json()) as {
      batchId: string;
      jobs: Array<{ id: string; kind: string; serviceId: string; batchId: string }>;
    };

    expect(response.status).toBe(202);
    expect(body.batchId).toBeTruthy();
    expect(body.jobs).toHaveLength(2);
    expect(body.jobs.map((job) => job.serviceId)).toEqual([git.id, compose.id]);
    expect(body.jobs.every((job) => job.kind === "check")).toBe(true);
    expect(body.jobs.every((job) => job.batchId === body.batchId)).toBe(true);
    expect(listJobs(db(), { batchId: body.batchId }).total).toBe(2);
  });

  it("queues apply jobs for enabled non-container services", async () => {
    const git = createService(gitCandidate());
    const compose = createService(composeCandidate());

    const response = await POST_BULK(createRequest({ action: "apply", ids: [git.id, compose.id] }));
    const body = (await response.json()) as {
      batchId: string;
      jobs: Array<{ kind: string; serviceId: string }>;
    };

    expect(response.status).toBe(202);
    expect(body.jobs).toHaveLength(2);
    expect(body.jobs.every((job) => job.kind === "apply")).toBe(true);
    expect(listJobs(db(), { batchId: body.batchId }).total).toBe(2);
  });

  it("rejects an apply for a service that is not enabled", async () => {
    const service = createService(gitCandidate(), "disabled");

    const response = await POST_BULK(createRequest({ action: "apply", ids: [service.id] }));

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("rejects an apply for a missing service", async () => {
    const service = createService(gitCandidate(), "missing");

    const response = await POST_BULK(createRequest({ action: "apply", ids: [service.id] }));

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("deduplicates ids and skips services that already have an active job", async () => {
    const first = createService(gitCandidate("first"));
    const second = createService(composeCandidate("second"));
    createJob(db(), { kind: "check", serverId: first.serverId, serviceId: first.id });

    const response = await POST_BULK(
      createRequest({ action: "check", ids: [first.id, second.id, first.id] }),
    );
    const body = (await response.json()) as {
      batchId: string;
      jobs: Array<{ serviceId: string }>;
      skipped: string[];
    };

    expect(response.status).toBe(202);
    expect(body.jobs.map((job) => job.serviceId)).toEqual([second.id]);
    expect(body.skipped).toEqual([first.id]);
    expect(listJobs(db(), { batchId: body.batchId }).total).toBe(1);
  });

  it("returns an empty batch when every selected service is already active", async () => {
    const service = createService(gitCandidate());
    createJob(db(), { kind: "apply", serverId: service.serverId, serviceId: service.id });

    const response = await POST_BULK(createRequest({ action: "apply", ids: [service.id] }));
    const body = (await response.json()) as {
      batchId: string;
      jobs: unknown[];
      skipped: string[];
    };

    expect(response.status).toBe(202);
    expect(body.batchId).toBeTruthy();
    expect(body.jobs).toEqual([]);
    expect(body.skipped).toEqual([service.id]);
  });

  it("allows checking a standalone container", async () => {
    const container = createService(containerCandidate());

    const response = await POST_BULK(createRequest({ action: "check", ids: [container.id] }));
    const body = (await response.json()) as { jobs: Array<{ kind: string }> };

    expect(response.status).toBe(202);
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0]?.kind).toBe("check");
  });

  it("rejects more than 100 ids without creating jobs", async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `service-${index}`);

    const response = await POST_BULK(createRequest({ action: "check", ids }));

    expect(response.status).toBe(400);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("returns 404 when any selected service does not exist", async () => {
    const service = createService(gitCandidate());

    const response = await POST_BULK(
      createRequest({ action: "check", ids: [service.id, "missing"] }),
    );

    expect(response.status).toBe(404);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("validates the action and the body", async () => {
    const badAction = await POST_BULK(createRequest({ action: "scan", ids: ["a"] }));
    const badBody = await POST_BULK(createRequest({ action: "check", ids: [] }));

    expect(badAction.status).toBe(400);
    expect(badBody.status).toBe(400);
  });

  it("rejects cross-origin requests", async () => {
    const service = createService(gitCandidate());

    const response = await POST_BULK(
      createRequest({ action: "check", ids: [service.id] }, { origin: "http://evil.example" }),
    );

    expect(response.status).toBe(403);
    expect(listJobs(db()).rows).toEqual([]);
  });
});

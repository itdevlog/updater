import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { POST as APPLY } from "@/app/api/services/[id]/apply/route";
import { GET as PREVIEW } from "@/app/api/services/[id]/preview/route";
import { POST as PREVIEW_POST } from "@/app/api/services/preview/route";
import type { Database } from "@/lib/db/client";
import { createJob, listJobs } from "@/lib/db/repositories/jobs";
import { createServer, listServers } from "@/lib/db/repositories/servers";
import { setServiceState, upsertDiscoveredService } from "@/lib/db/repositories/services";
import type { Service } from "@/lib/domain/service";
import type { ServiceCandidate, ServiceState } from "@/lib/domain/types";

import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";
const NOW = 4_000;

function db(): Database {
  return state.db as Database;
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

function createTestServer(): ReturnType<typeof createServer> {
  return createServer(db(), {
    name: "vps-1",
    host: "192.0.2.10",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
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

function systemdCandidate(unit = "api.service"): ServiceCandidate {
  return {
    type: "systemd",
    name: unit,
    identifier: unit,
    path: null,
    config: { unit, repoPath: null, updateCommand: "/opt/app/update.sh" },
  };
}

beforeEach(() => {
  state.db = createTestDb();
});

describe("POST /api/services/[id]/apply", () => {
  it("queues an apply job for an enabled service", async () => {
    const service = createService(systemdCandidate());

    const response = await APPLY(
      createRequest(`/api/services/${service.id}/apply`, {}),
      context(service.id),
    );
    const body = (await response.json()) as {
      job: { id: string; kind: string; serviceId: string };
    };

    expect(response.status).toBe(202);
    expect(body.job).toMatchObject({ kind: "apply", serviceId: service.id });
    expect(listJobs(db()).rows[0]).toMatchObject({
      id: body.job.id,
      status: "queued",
      kind: "apply",
    });
  });

  it("rejects a service that is not enabled and creates no job", async () => {
    const service = createService(systemdCandidate(), "disabled");

    const response = await APPLY(
      createRequest(`/api/services/${service.id}/apply`, {}),
      context(service.id),
    );

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("rejects an apply while a job is active for the service", async () => {
    const service = createService(systemdCandidate());
    createJob(db(), {
      kind: "check",
      serverId: service.serverId,
      serviceId: service.id,
    });

    const response = await APPLY(
      createRequest(`/api/services/${service.id}/apply`, {}),
      context(service.id),
    );

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toHaveLength(1);
  });

  it("returns 404 for an unknown service", async () => {
    const response = await APPLY(
      createRequest("/api/services/missing/apply", {}),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });

  it("rejects cross-origin requests", async () => {
    const service = createService(systemdCandidate());

    const response = await APPLY(
      createRequest(`/api/services/${service.id}/apply`, {}, { origin: "http://evil.example" }),
      context(service.id),
    );

    expect(response.status).toBe(403);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("keeps standalone containers forbidden", async () => {
    const service = createService({
      type: "container",
      name: "web",
      identifier: "web",
      path: null,
      config: { containerName: "web", image: "nginx:1.27" },
    });

    const response = await APPLY(
      createRequest(`/api/services/${service.id}/apply`, {}),
      context(service.id),
    );

    expect(response.status).toBe(400);
    expect(listJobs(db()).rows).toEqual([]);
  });
});

describe("GET /api/services/[id]/preview", () => {
  it("returns exact commands for a disabled service", async () => {
    const unit = "api.service";
    const service = createService(
      {
        type: "systemd",
        name: unit,
        identifier: unit,
        path: "/srv/repo",
        config: { unit, repoPath: "/srv/repo", updateCommand: null },
      },
      "disabled",
    );

    const response = await PREVIEW(
      createRequest(`/api/services/${service.id}/preview`),
      context(service.id),
    );
    const body = (await response.json()) as { preview: Array<{ label: string; command: string }> };

    expect(response.status).toBe(200);
    expect(body.preview.map((item) => item.command)).toEqual([
      "git -C '/srv/repo' status --porcelain=v1",
      "git -C '/srv/repo' pull --ff-only",
      "sudo -n systemctl restart 'api.service'",
      "systemctl is-active 'api.service'",
      "systemctl status --no-pager -n 5 'api.service'",
    ]);
  });

  it("returns an empty preview for a container", async () => {
    const service = createService({
      type: "container",
      name: "web",
      identifier: "web",
      path: null,
      config: { containerName: "web", image: "nginx:1.27" },
    });

    const response = await PREVIEW(
      createRequest(`/api/services/${service.id}/preview`),
      context(service.id),
    );
    const body = (await response.json()) as { preview: unknown[] };

    expect(response.status).toBe(200);
    expect(body.preview).toEqual([]);
  });

  it("returns 404 for an unknown service", async () => {
    const response = await PREVIEW(
      createRequest("/api/services/missing/preview"),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

describe("POST /api/services/preview", () => {
  it("previews a draft config without persisting a service", async () => {
    const response = await PREVIEW_POST(
      createRequest("/api/services/preview", {
        type: "git",
        config: {
          repoPath: "/srv/my app",
          restartCommand: "sudo -n systemctl restart api.service",
          restartKind: "systemd",
          systemdUnit: "api.service",
        },
      }),
    );
    const body = (await response.json()) as { preview: Array<{ command: string }> };

    expect(response.status).toBe(200);
    expect(body.preview.map((item) => item.command)).toEqual([
      "git -C '/srv/my app' status --porcelain=v1",
      "git -C '/srv/my app' pull --ff-only",
      "sudo -n systemctl restart api.service",
      "systemctl is-active 'api.service'",
    ]);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("previews a saved service by id", async () => {
    const service = createService(systemdCandidate("worker.service"));

    const response = await PREVIEW_POST(
      createRequest("/api/services/preview", { serviceId: service.id }),
    );
    const body = (await response.json()) as { preview: Array<{ command: string }> };

    expect(response.status).toBe(200);
    expect(body.preview.map((item) => item.command)).toContain("/opt/app/update.sh");
  });

  it("previews several saved services at once", async () => {
    const first = createService(systemdCandidate("first.service"));
    const second = createService(systemdCandidate("second.service"));

    const response = await PREVIEW_POST(
      createRequest("/api/services/preview", { ids: [first.id, second.id] }),
    );
    const body = (await response.json()) as {
      previews: Array<{ serviceId: string; preview: Array<{ command: string }> }>;
    };

    expect(response.status).toBe(200);
    expect(body.previews.map((entry) => entry.serviceId)).toEqual([first.id, second.id]);
    expect(body.previews[0]?.preview.map((item) => item.command)).toContain(
      "sudo -n systemctl restart 'first.service'",
    );
  });

  it("validates an unknown service type", async () => {
    const response = await PREVIEW_POST(
      createRequest("/api/services/preview", { type: "unknown", config: {} }),
    );

    expect(response.status).toBe(400);
  });

  it("validates an invalid draft config", async () => {
    const response = await PREVIEW_POST(
      createRequest("/api/services/preview", {
        type: "git",
        config: { repoPath: "relative/path" },
      }),
    );

    expect(response.status).toBe(400);
  });
});

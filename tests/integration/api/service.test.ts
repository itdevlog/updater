import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { DELETE, GET, PATCH } from "@/app/api/services/[id]/route";
import { POST as POST_CHECK } from "@/app/api/services/[id]/check/route";
import { POST as POST_STATE } from "@/app/api/services/[id]/state/route";
import type { Database } from "@/lib/db/client";
import { insertServiceCheck } from "@/lib/db/repositories/checks";
import { createJob, listJobs } from "@/lib/db/repositories/jobs";
import { createServer, listServers } from "@/lib/db/repositories/servers";
import {
  getService,
  getServiceRow,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { Service } from "@/lib/domain/service";
import type { ServiceCandidate, ServiceState } from "@/lib/domain/types";

import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";
const NOW = 7_000;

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
    host: "192.0.2.70",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:service",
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

function gitCandidate(repoPath = "/srv/api"): ServiceCandidate {
  return {
    type: "git",
    name: "api",
    identifier: repoPath,
    path: repoPath,
    config: {
      repoPath,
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

beforeEach(() => {
  state.db = createTestDb();
});

describe("GET /api/services/[id]", () => {
  it("returns the service with its checks and jobs", async () => {
    const service = createService(gitCandidate());
    insertServiceCheck(
      db(),
      service.id,
      {
        status: "ok",
        currentVersion: "1.0.0",
        availableVersion: "1.0.0",
        updateAvailable: false,
        details: { branch: "main" },
      },
      1_000,
    );
    const job = createJob(db(), {
      kind: "check",
      serverId: service.serverId,
      serviceId: service.id,
    });

    const response = await GET(createRequest(`/api/services/${service.id}`), context(service.id));
    const body = (await response.json()) as {
      service: { id: string; config: { repoPath: string } };
      checks: Array<{ details: { branch: string } }>;
      jobs: Array<{ id: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.service.id).toBe(service.id);
    expect(body.service.config.repoPath).toBe("/srv/api");
    expect(body.checks[0]?.details.branch).toBe("main");
    expect(body.jobs.map((row) => row.id)).toEqual([job.id]);
  });

  it("returns 404 for an unknown service", async () => {
    const response = await GET(createRequest("/api/services/missing"), context("missing"));

    expect(response.status).toBe(404);
  });
});

describe("PATCH /api/services/[id]", () => {
  it("renames a service", async () => {
    const service = createService(gitCandidate());

    const response = await PATCH(
      createRequest(`/api/services/${service.id}`, { name: "renamed" }, { method: "PATCH" }),
      context(service.id),
    );
    const body = (await response.json()) as { service: { name: string } };

    expect(response.status).toBe(200);
    expect(body.service.name).toBe("renamed");
    expect(getService(db(), service.id).name).toBe("renamed");
  });

  it("updates a config through the shared schema", async () => {
    const service = createService(gitCandidate());

    const response = await PATCH(
      createRequest(
        `/api/services/${service.id}`,
        { config: { ...gitConfig(), branch: "release" } },
        { method: "PATCH" },
      ),
      context(service.id),
    );
    const body = (await response.json()) as { service: { config: { branch: string } } };

    expect(response.status).toBe(200);
    expect(body.service.config.branch).toBe("release");
  });

  it("rejects an invalid config with 400 and leaves the stored config unchanged", async () => {
    const service = createService(gitCandidate());

    const response = await PATCH(
      createRequest(
        `/api/services/${service.id}`,
        { config: { repoPath: "relative" } },
        { method: "PATCH" },
      ),
      context(service.id),
    );

    expect(response.status).toBe(400);
    expect(getService(db(), service.id).config).toMatchObject({ repoPath: "/srv/api" });
  });

  it("rejects an empty patch", async () => {
    const service = createService(gitCandidate());

    const response = await PATCH(
      createRequest(`/api/services/${service.id}`, {}, { method: "PATCH" }),
      context(service.id),
    );

    expect(response.status).toBe(400);
  });

  it("rejects cross-origin changes", async () => {
    const service = createService(gitCandidate());

    const response = await PATCH(
      createRequest(
        `/api/services/${service.id}`,
        { name: "renamed" },
        { method: "PATCH", origin: "http://evil.example" },
      ),
      context(service.id),
    );

    expect(response.status).toBe(403);
    expect(getService(db(), service.id).name).toBe("api");
  });
});

describe("DELETE /api/services/[id]", () => {
  it("refuses to delete an enabled service", async () => {
    const service = createService(gitCandidate(), "enabled");

    const response = await DELETE(
      createRequest(`/api/services/${service.id}`, undefined, { method: "DELETE" }),
      context(service.id),
    );

    expect(response.status).toBe(409);
    expect(getServiceRow(db(), service.id)).toBeDefined();
  });

  it("deletes a service that is not enabled", async () => {
    const service = createService(gitCandidate(), "disabled");

    const response = await DELETE(
      createRequest(`/api/services/${service.id}`, undefined, { method: "DELETE" }),
      context(service.id),
    );
    const body = (await response.json()) as { deleted: boolean };

    expect(response.status).toBe(200);
    expect(body.deleted).toBe(true);
    expect(getServiceRow(db(), service.id)).toBeUndefined();
  });

  it("returns 404 for an unknown service", async () => {
    const response = await DELETE(
      createRequest("/api/services/missing", undefined, { method: "DELETE" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

describe("POST /api/services/[id]/state", () => {
  it("updates the service state", async () => {
    const service = createService(gitCandidate(), "disabled");

    const response = await POST_STATE(
      createRequest(`/api/services/${service.id}/state`, { state: "enabled" }),
      context(service.id),
    );
    const body = (await response.json()) as { service: { state: string } };

    expect(response.status).toBe(200);
    expect(body.service.state).toBe("enabled");
    expect(getService(db(), service.id).state).toBe("enabled");
  });

  it("rejects an unknown or discovery-owned state", async () => {
    const service = createService(gitCandidate(), "disabled");

    for (const state of ["missing", "discovered", "bogus"]) {
      const response = await POST_STATE(
        createRequest(`/api/services/${service.id}/state`, { state }),
        context(service.id),
      );
      expect(response.status, state).toBe(400);
    }
  });

  it("returns 404 for an unknown service", async () => {
    const response = await POST_STATE(
      createRequest("/api/services/missing/state", { state: "enabled" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

describe("POST /api/services/[id]/check", () => {
  it("queues a check job for the service", async () => {
    const service = createService(gitCandidate());

    const response = await POST_CHECK(
      createRequest(`/api/services/${service.id}/check`, {}),
      context(service.id),
    );
    const body = (await response.json()) as { job: { id: string; kind: string } };

    expect(response.status).toBe(202);
    expect(body.job.kind).toBe("check");
    expect(listJobs(db(), { serviceId: service.id }).total).toBe(1);
  });

  it("rejects a duplicate while a job is active", async () => {
    const service = createService(gitCandidate());
    createJob(db(), { kind: "check", serverId: service.serverId, serviceId: service.id });

    const response = await POST_CHECK(
      createRequest(`/api/services/${service.id}/check`, {}),
      context(service.id),
    );

    expect(response.status).toBe(409);
    expect(listJobs(db(), { serviceId: service.id }).total).toBe(1);
  });

  it("returns 404 for an unknown service", async () => {
    const response = await POST_CHECK(
      createRequest("/api/services/missing/check", {}),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

function gitConfig(): Record<string, unknown> {
  return {
    repoPath: "/srv/api",
    branch: "main",
    remote: "origin",
    buildCommand: null,
    restartCommand: "sudo -n systemctl restart api.service",
    restartKind: "systemd",
    systemdUnit: "api.service",
    composeProject: null,
  };
}

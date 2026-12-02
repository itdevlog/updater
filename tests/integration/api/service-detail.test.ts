import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DELETE as deleteServiceRoute,
  GET as getServiceRoute,
  PATCH as patchServiceRoute,
} from "@/app/api/services/[id]/route";
import { POST as stateRoute } from "@/app/api/services/[id]/state/route";
import { POST as checkRoute } from "@/app/api/services/[id]/check/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { listJobs } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { servers } from "@/lib/db/schema";
import type { Service } from "@/lib/domain/service";
import type { ComposeConfig, GitConfig } from "@/lib/domain/service-config";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const NOW = 1_700_000_600_000;

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface ServiceBody {
  service: Service;
}

interface DetailBody {
  service: Service;
  server: { id: string; name: string };
  checks: Array<{ id: string; status: string }>;
  jobs: Array<{ id: string; kind: string }>;
  lastSuccessfulCheckAt: number | null;
  eligibility: { eligible: boolean; code: string | null; reasonKey: string | null };
}

function gitConfig(overrides: Partial<GitConfig> = {}): GitConfig {
  return {
    repoPath: "/srv/repo",
    branch: "main",
    remote: "origin",
    buildCommand: "npm run build",
    restartCommand: "sudo -n systemctl restart 'api.service'",
    restartKind: "systemd",
    systemdUnit: "api.service",
    composeProject: null,
    ...overrides,
  };
}

const composeConfig: ComposeConfig = {
  projectName: "web",
  configFiles: ["/srv/web/compose.yml"],
  workdir: "/srv/web",
  buildServices: ["api"],
};

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-service-detail-api-"));
  const keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.DATABASE_PATH = path.join(dataDir, "updater.db");
  process.env.KEYS_DIR = keysDir;
  process.env.MIGRATIONS_DIR = MIGRATIONS_DIR;
  process.env.TRUST_PROXY = "false";
  process.env.COOKIE_SECURE = "false";

  db = getDb();
  token = await createSessionToken(SECRET);
});

afterAll(() => {
  try {
    db.$client.close();
  } catch {
    // The shared connection may already be closed by a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.delete(servers).run();
  mutationRateLimiter.reset("admin:local");
  hostCounter = 0;
});

function request(
  pathname: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
  authenticated = true,
): NextRequest {
  const headers = new Headers(init.headers);

  if (authenticated) {
    headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  }
  if (init.method !== undefined && init.method !== "GET") {
    headers.set("origin", BASE_URL);
  }

  return new NextRequest(`${BASE_URL}${pathname}`, { ...init, headers });
}

function jsonRequest(
  pathname: string,
  body: unknown,
  method: "POST" | "PATCH" | "DELETE" = "POST",
  authenticated = true,
): NextRequest {
  return request(
    pathname,
    {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    authenticated,
  );
}

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

function createTestServer() {
  hostCounter += 1;
  return createServer(db, {
    name: `detail-server-${hostCounter}`,
    host: `192.0.2.${100 + hostCounter}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"c".repeat(43)}`,
  });
}

function createGitService(state: "enabled" | "disabled" | "discovered" = "enabled"): Service {
  const target = createTestServer();
  const row = upsertDiscoveredService(
    db,
    target.id,
    {
      type: "git",
      name: "repo",
      identifier: "/srv/repo",
      path: "/srv/repo",
      config: gitConfig(),
    },
    NOW,
  ).service;

  return state === "discovered" ? row : setServiceState(db, row.id, state);
}

describe("service detail GET API", () => {
  it("returns the service, server, checks, jobs and eligibility", async () => {
    const service = createGitService();
    updateServiceCheck(
      db,
      service.id,
      {
        status: "update_available",
        currentVersion: "abc1234",
        availableVersion: "def5678",
        updateAvailable: true,
        details: {},
      },
      2_000,
    );

    const response = await getServiceRoute(
      request(`/api/services/${service.id}`),
      routeContext(service.id),
    );
    const body = (await response.json()) as DetailBody;

    expect(response.status).toBe(200);
    expect(body.service.id).toBe(service.id);
    expect(body.server.name).toBe("detail-server-1");
    expect(body.checks[0]?.status).toBe("update_available");
    expect(body.lastSuccessfulCheckAt).toBe(2_000);
    expect(body.eligibility).toMatchObject({ eligible: true });
  });

  it("returns 404 for an unknown service", async () => {
    const response = await getServiceRoute(
      request("/api/services/missing"),
      routeContext("missing"),
    );

    expect(response.status).toBe(404);
  });
});

describe("service PATCH API", () => {
  it("renames a service and bumps the snapshot version even within one millisecond", async () => {
    const service = createGitService();
    const before = getService(db, service.id);

    const first = await patchServiceRoute(
      jsonRequest(`/api/services/${service.id}`, { name: "renamed" }, "PATCH"),
      routeContext(service.id),
    );
    const firstBody = (await first.json()) as ServiceBody;
    const second = await patchServiceRoute(
      jsonRequest(`/api/services/${service.id}`, { name: "renamed-again" }, "PATCH"),
      routeContext(service.id),
    );
    const secondBody = (await second.json()) as ServiceBody;

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(firstBody.service.name).toBe("renamed");
    expect(secondBody.service.name).toBe("renamed-again");
    expect(firstBody.service.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(secondBody.service.updatedAt).toBeGreaterThan(firstBody.service.updatedAt);
  });

  it("validates and persists a type-specific config atomically with the name", async () => {
    const service = createGitService();
    const before = getService(db, service.id);
    const nextConfig = gitConfig({ buildCommand: "npm run build:next", branch: "release" });

    const response = await patchServiceRoute(
      jsonRequest(
        `/api/services/${service.id}`,
        { name: "release repo", config: nextConfig },
        "PATCH",
      ),
      routeContext(service.id),
    );
    const body = (await response.json()) as ServiceBody;

    expect(response.status).toBe(200);
    expect(body.service.name).toBe("release repo");
    expect(body.service.config).toEqual(nextConfig);
    expect(body.service.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(getService(db, service.id)).toMatchObject({
      name: "release repo",
      config: nextConfig,
    });
  });

  it("rejects unsafe per-type config without changing the stored service", async () => {
    const service = createGitService();
    const before = getService(db, service.id);

    const invalidCases: Array<{ type: "git" | "compose"; config: unknown }> = [
      { type: "git", config: { ...gitConfig(), repoPath: "relative" } },
      { type: "compose", config: { ...composeConfig, workdir: "relative" } },
    ];

    for (const invalid of invalidCases) {
      const response = await patchServiceRoute(
        jsonRequest(`/api/services/${service.id}`, { config: invalid.config }, "PATCH"),
        routeContext(service.id),
      );
      expect(response.status).toBe(400);
    }

    expect(getService(db, service.id)).toMatchObject({
      name: before.name,
      config: before.config,
      updatedAt: before.updatedAt,
    });
  });

  it("rejects empty patches, unknown fields and cross-origin writes", async () => {
    const service = createGitService();

    const empty = await patchServiceRoute(
      jsonRequest(`/api/services/${service.id}`, {}, "PATCH"),
      routeContext(service.id),
    );
    expect(empty.status).toBe(400);

    const unknown = await patchServiceRoute(
      jsonRequest(`/api/services/${service.id}`, { name: "x", extra: true }, "PATCH"),
      routeContext(service.id),
    );
    expect(unknown.status).toBe(400);

    const crossOrigin = await patchServiceRoute(
      new NextRequest(`${BASE_URL}/api/services/${service.id}`, {
        method: "PATCH",
        headers: {
          cookie: `${SESSION_COOKIE}=${token}`,
          "content-type": "application/json",
          origin: "http://evil.local",
        },
        body: JSON.stringify({ name: "x" }),
      }),
      routeContext(service.id),
    );
    expect(crossOrigin.status).toBe(403);
  });
});

describe("service state API", () => {
  it("enables, disables and ignores a discovered service", async () => {
    const service = createGitService("discovered");

    for (const state of ["enabled", "disabled", "ignored"] as const) {
      const response = await stateRoute(
        jsonRequest(`/api/services/${service.id}/state`, { state }),
        routeContext(service.id),
      );
      const body = (await response.json()) as ServiceBody;

      expect(response.status).toBe(200);
      expect(body.service.state).toBe(state);
      expect(getService(db, service.id).state).toBe(state);
    }
  });

  it("rejects discovery-only missing state and unknown services", async () => {
    const service = createGitService();

    const missingState = await stateRoute(
      jsonRequest(`/api/services/${service.id}/state`, { state: "missing" }),
      routeContext(service.id),
    );
    expect(missingState.status).toBe(400);

    const missingService = await stateRoute(
      jsonRequest("/api/services/missing/state", { state: "enabled" }),
      routeContext("missing"),
    );
    expect(missingService.status).toBe(404);
  });
});

describe("service check API", () => {
  it("enqueues one check and reports an equivalent active job as duplicate", async () => {
    const service = createGitService();

    const first = await checkRoute(
      jsonRequest(`/api/services/${service.id}/check`, {}),
      routeContext(service.id),
    );
    const firstBody = (await first.json()) as {
      outcome: string;
      job: { id: string; kind: string; serviceId: string | null };
    };
    const second = await checkRoute(
      jsonRequest(`/api/services/${service.id}/check`, {}),
      routeContext(service.id),
    );
    const secondBody = (await second.json()) as {
      outcome: string;
      job: { id: string };
    };

    expect(first.status).toBe(200);
    expect(firstBody.outcome).toBe("created");
    expect(firstBody.job).toMatchObject({ kind: "check", serviceId: service.id });
    expect(second.status).toBe(200);
    expect(secondBody.outcome).toBe("duplicate");
    expect(secondBody.job.id).toBe(firstBody.job.id);
    expect(listJobs(db).total).toBe(1);
  });

  it("allows a read-only container check and returns 404 for an unknown service", async () => {
    const target = createTestServer();
    const container = upsertDiscoveredService(
      db,
      target.id,
      {
        type: "container",
        name: "web",
        identifier: "web",
        path: null,
        config: { containerName: "web", image: "nginx:latest" },
      },
      NOW,
    ).service;
    setServiceState(db, container.id, "enabled");

    const response = await checkRoute(
      jsonRequest(`/api/services/${container.id}/check`, {}),
      routeContext(container.id),
    );
    expect(response.status).toBe(200);

    const missing = await checkRoute(
      jsonRequest("/api/services/missing/check", {}),
      routeContext("missing"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("service DELETE API", () => {
  it("deletes a non-enabled service", async () => {
    const service = createGitService("disabled");

    const response = await deleteServiceRoute(
      jsonRequest(`/api/services/${service.id}`, undefined, "DELETE"),
      routeContext(service.id),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(() => getService(db, service.id)).toThrow();
  });

  it("refuses to delete an enabled service and returns 404 for an unknown one", async () => {
    const service = createGitService("enabled");

    const enabled = await deleteServiceRoute(
      jsonRequest(`/api/services/${service.id}`, undefined, "DELETE"),
      routeContext(service.id),
    );
    expect(enabled.status).toBe(409);
    expect(await enabled.json()).toMatchObject({ error: { code: "SERVICE_ENABLED" } });
    expect(getService(db, service.id).id).toBe(service.id);

    const missing = await deleteServiceRoute(
      jsonRequest("/api/services/missing", undefined, "DELETE"),
      routeContext("missing"),
    );
    expect(missing.status).toBe(404);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as previewRoute } from "@/app/api/services/[id]/preview/route";
import { POST as applyRoute } from "@/app/api/services/[id]/apply/route";
import { POST as unsavedPreviewRoute } from "@/app/api/services/preview/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { listJobs } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  updateServiceConfig,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { servers } from "@/lib/db/schema";
import { hashCommandPlan, type CommandPlan } from "@/lib/domain/command-plan";
import type { Service } from "@/lib/domain/service";
import type { GitConfig } from "@/lib/domain/service-config";
import { parseJobPayload } from "@/lib/domain/job";
import { strategyFor } from "@/lib/updaters";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const NOW = 1_700_000_400_000;

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface PreviewBody {
  preview: Array<{ phase: string; command: string; mutating: boolean; labelKey: string }>;
  commandPlan: CommandPlan;
  commandPlanHash: string;
  serviceUpdatedAt: number;
  warnings: string[];
}

interface ApplyBody {
  outcome: "created" | "duplicate";
  job: { id: string; kind: string; status: string; serviceId: string | null };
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

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-preview-api-"));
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

function jsonRequest(pathname: string, body: unknown, authenticated = true): NextRequest {
  return request(
    pathname,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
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
    name: `preview-server-${hostCounter}`,
    host: `203.0.113.${200 + hostCounter}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"e".repeat(43)}`,
  });
}

function createGitService(): Service {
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

  return setServiceState(db, row.id, "enabled");
}

function createRestartlessGitService(): Service {
  const target = createTestServer();
  const row = upsertDiscoveredService(
    db,
    target.id,
    {
      type: "git",
      name: "restartless-repo",
      identifier: "/srv/restartless",
      path: "/srv/restartless",
      config: gitConfig({
        repoPath: "/srv/restartless",
        restartCommand: null,
        restartKind: null,
        systemdUnit: null,
      }),
    },
    NOW,
  ).service;

  return setServiceState(db, row.id, "enabled");
}

function createContainerService(): Service {
  const target = createTestServer();
  const row = upsertDiscoveredService(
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

  return setServiceState(db, row.id, "enabled");
}

describe("service preview API", () => {
  it("returns the stored plan, canonical hash and snapshot version without persisting anything", async () => {
    const service = createGitService();
    const before = getService(db, service.id);

    const response = await previewRoute(
      request(`/api/services/${service.id}/preview`),
      routeContext(service.id),
    );
    const body = (await response.json()) as PreviewBody;

    expect(response.status).toBe(200);
    expect(body.commandPlanHash).toBe(hashCommandPlan(body.commandPlan));
    expect(body.serviceUpdatedAt).toBe(before.updatedAt);
    expect(body.preview).toEqual(
      strategyFor(before)
        .preview(before)
        .map(({ phase, command, mutating, labelKey }) => ({ phase, command, mutating, labelKey })),
    );
    expect(body.warnings).toEqual(expect.any(Array));
    expect(getService(db, service.id)).toMatchObject({
      config: before.config,
      updatedAt: before.updatedAt,
    });
  });

  it("returns an empty plan with a restart warning for a stored restartless git service", async () => {
    const service = createRestartlessGitService();

    const response = await previewRoute(
      request(`/api/services/${service.id}/preview`),
      routeContext(service.id),
    );
    const body = (await response.json()) as PreviewBody;
    const emptyPlan: CommandPlan = { version: 1, steps: [] };

    expect(response.status).toBe(200);
    expect(body.commandPlan).toEqual(emptyPlan);
    expect(body.preview).toEqual([]);
    expect(body.commandPlanHash).toBe(hashCommandPlan(emptyPlan));
    expect(body.warnings.join(" ")).toMatch(/restart/i);
    expect(getService(db, service.id)).toMatchObject({
      config: service.config,
      updatedAt: service.updatedAt,
    });
  });

  it("requires a session", async () => {
    const service = createGitService();

    const response = await previewRoute(
      request(`/api/services/${service.id}/preview`, {}, false),
      routeContext(service.id),
    );

    expect(response.status).toBe(401);
  });

  it("returns 404 for a missing service", async () => {
    const response = await previewRoute(
      request("/api/services/missing/preview"),
      routeContext("missing"),
    );

    expect(response.status).toBe(404);
  });

  it("builds a preview from an unsaved, validated config without persisting it", async () => {
    const service = createGitService();
    const before = getService(db, service.id);
    const unsaved = gitConfig({ buildCommand: "npm run build:unsaved" });

    const response = await unsavedPreviewRoute(
      jsonRequest("/api/services/preview", { serviceId: service.id, config: unsaved }),
    );
    const body = (await response.json()) as PreviewBody;

    expect(response.status).toBe(200);
    expect(body.commandPlanHash).toBe(hashCommandPlan(body.commandPlan));
    expect(body.serviceUpdatedAt).toBe(before.updatedAt);
    expect(body.commandPlan.steps.some((step) => step.command.includes("build:unsaved"))).toBe(
      true,
    );
    expect(getService(db, service.id).config).toEqual(before.config);
  });

  it("returns an empty unsaved preview plan for a restartless git config", async () => {
    const service = createGitService();
    const before = getService(db, service.id);
    const unsaved = gitConfig({
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
    });

    const response = await unsavedPreviewRoute(
      jsonRequest("/api/services/preview", { serviceId: service.id, config: unsaved }),
    );
    const body = (await response.json()) as PreviewBody;

    expect(response.status).toBe(200);
    expect(body.commandPlan).toEqual({ version: 1, steps: [] });
    expect(body.preview).toEqual([]);
    expect(body.warnings.join(" ")).toMatch(/restart/i);
    expect(getService(db, service.id)).toMatchObject({
      config: before.config,
      updatedAt: before.updatedAt,
    });
  });

  it("rejects an invalid unsaved config", async () => {
    const service = createGitService();

    const response = await unsavedPreviewRoute(
      jsonRequest("/api/services/preview", {
        serviceId: service.id,
        config: { ...gitConfig(), repoPath: "relative" },
      }),
    );

    expect(response.status).toBe(400);
  });
});

describe("service apply API", () => {
  it("enqueues an apply job with the immutable preview payload", async () => {
    const service = createGitService();
    const previewResponse = await previewRoute(
      request(`/api/services/${service.id}/preview`),
      routeContext(service.id),
    );
    const preview = (await previewResponse.json()) as PreviewBody;

    const response = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, {
        serviceUpdatedAt: preview.serviceUpdatedAt,
        commandPlanHash: preview.commandPlanHash,
      }),
      routeContext(service.id),
    );
    const body = (await response.json()) as ApplyBody;

    expect(response.status).toBe(200);
    expect(body.outcome).toBe("created");
    expect(body.job).toMatchObject({
      kind: "apply",
      status: "queued",
      serviceId: service.id,
    });

    const jobs = listJobs(db);
    expect(jobs.total).toBe(1);
    const payload = parseJobPayload("apply", jobs.rows[0]?.payload);
    expect(payload).toMatchObject({
      kind: "apply",
      serviceUpdatedAt: preview.serviceUpdatedAt,
      configSnapshot: service.config,
      commandPlan: preview.commandPlan,
      commandPlanHash: preview.commandPlanHash,
    });
    const payloadRecord = payload as unknown as Record<string, unknown>;
    expect(Object.keys(payloadRecord).sort()).toEqual([
      "commandPlan",
      "commandPlanHash",
      "configSnapshot",
      "kind",
      "serviceUpdatedAt",
    ]);
  });

  it("rejects a stale serviceUpdatedAt with PREVIEW_STALE and enqueues nothing", async () => {
    const service = createGitService();
    const plan = strategyFor(service).buildPlan(service);

    const response = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, {
        serviceUpdatedAt: service.updatedAt - 1,
        commandPlanHash: hashCommandPlan(plan),
      }),
      routeContext(service.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "PREVIEW_STALE" } });
    expect(listJobs(db).total).toBe(0);
  });

  it("rejects a stale command plan hash with PREVIEW_STALE and enqueues nothing", async () => {
    const service = createGitService();

    const response = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, {
        serviceUpdatedAt: service.updatedAt,
        commandPlanHash: "0".repeat(64),
      }),
      routeContext(service.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "PREVIEW_STALE" } });
    expect(listJobs(db).total).toBe(0);
  });

  it("rejects an apply when the config changed between preview and enqueue", async () => {
    const service = createGitService();
    const previewResponse = await previewRoute(
      request(`/api/services/${service.id}/preview`),
      routeContext(service.id),
    );
    const preview = (await previewResponse.json()) as PreviewBody;

    const changed = updateServiceConfig(
      db,
      service.id,
      gitConfig({ buildCommand: "npm run build:changed" }),
    );
    expect(changed.updatedAt).not.toBe(preview.serviceUpdatedAt);

    const response = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, {
        serviceUpdatedAt: preview.serviceUpdatedAt,
        commandPlanHash: preview.commandPlanHash,
      }),
      routeContext(service.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "PREVIEW_STALE" } });
    expect(listJobs(db).total).toBe(0);
  });

  it("rejects a container apply without enqueueing a job", async () => {
    const service = createContainerService();
    const plan = strategyFor(service).buildPlan(service);

    const response = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, {
        serviceUpdatedAt: service.updatedAt,
        commandPlanHash: hashCommandPlan(plan),
      }),
      routeContext(service.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "APPLY_NOT_SUPPORTED" } });
    expect(listJobs(db).total).toBe(0);
  });

  it("rejects a restartless empty plan with APPLY_NOT_SUPPORTED before enqueue", async () => {
    const service = createRestartlessGitService();
    const emptyPlan: CommandPlan = { version: 1, steps: [] };

    const response = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, {
        serviceUpdatedAt: service.updatedAt,
        commandPlanHash: hashCommandPlan(emptyPlan),
      }),
      routeContext(service.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "APPLY_NOT_SUPPORTED" } });
    expect(listJobs(db).total).toBe(0);
  });

  it("requires a session and a same-origin mutation", async () => {
    const service = createGitService();
    const plan = strategyFor(service).buildPlan(service);
    const body = {
      serviceUpdatedAt: service.updatedAt,
      commandPlanHash: hashCommandPlan(plan),
    };

    const unauthenticated = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, body, false),
      routeContext(service.id),
    );
    expect(unauthenticated.status).toBe(401);

    const crossOrigin = await applyRoute(
      new NextRequest(`${BASE_URL}/api/services/${service.id}/apply`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE}=${token}`,
          "content-type": "application/json",
          origin: "http://evil.local",
        },
        body: JSON.stringify(body),
      }),
      routeContext(service.id),
    );
    expect(crossOrigin.status).toBe(403);
    expect(listJobs(db).total).toBe(0);
  });

  it("returns duplicate for an equivalent active apply instead of creating a second job", async () => {
    const service = createGitService();
    const plan = strategyFor(service).buildPlan(service);
    const body = {
      serviceUpdatedAt: service.updatedAt,
      commandPlanHash: hashCommandPlan(plan),
    };

    const first = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, body),
      routeContext(service.id),
    );
    const firstBody = (await first.json()) as ApplyBody;
    const second = await applyRoute(
      jsonRequest(`/api/services/${service.id}/apply`, body),
      routeContext(service.id),
    );
    const secondBody = (await second.json()) as ApplyBody;

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(firstBody.outcome).toBe("created");
    expect(secondBody.outcome).toBe("duplicate");
    expect(secondBody.job.id).toBe(firstBody.job.id);
    expect(listJobs(db).total).toBe(1);
  });
});

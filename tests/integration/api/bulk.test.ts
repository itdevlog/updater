import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as bulkRoute } from "@/app/api/services/bulk/route";
import { POST as checkRoute } from "@/app/api/services/[id]/check/route";
import { bulkRateLimiter, mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { enqueueJob, listBatchItems, listJobs } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { servers } from "@/lib/db/schema";
import { parseJobPayload } from "@/lib/domain/job";
import type { Service } from "@/lib/domain/service";
import type { ComposeConfig, GitConfig } from "@/lib/domain/service-config";
import { buildServicePlanPreview } from "@/lib/updaters";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const NOW = 1_700_000_500_000;

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface BulkItem {
  id: string;
  outcome: "created" | "skipped" | "unsupported" | "failed";
  jobId?: string;
  code?: string;
}

interface BulkBody {
  batchId: string | null;
  items: BulkItem[];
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-bulk-api-"));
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
  bulkRateLimiter.reset("admin:local");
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
    name: `bulk-server-${hostCounter}`,
    host: `198.51.100.${10 + hostCounter}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"b".repeat(43)}`,
  });
}

function createService(
  candidate:
    | { type: "git"; config: GitConfig; name?: string; identifier?: string }
    | { type: "compose"; config: ComposeConfig; name?: string; identifier?: string }
    | {
        type: "container";
        config: { containerName: string; image: string };
        name?: string;
        identifier?: string;
      },
  state: "enabled" | "disabled" | "discovered" = "enabled",
): Service {
  const target = createTestServer();
  const type = candidate.type;
  const identifier =
    candidate.identifier ??
    (type === "git"
      ? candidate.config.repoPath
      : type === "compose"
        ? candidate.config.projectName
        : candidate.config.containerName);
  const row = upsertDiscoveredService(
    db,
    target.id,
    {
      type,
      name: candidate.name ?? identifier,
      identifier,
      path:
        type === "container"
          ? null
          : type === "git"
            ? candidate.config.repoPath
            : candidate.config.workdir,
      config: candidate.config,
    } as Parameters<typeof upsertDiscoveredService>[2],
    NOW,
  ).service;

  return state === "discovered" ? row : setServiceState(db, row.id, state);
}

function confirmationFor(service: Service) {
  const serviceRow = getService(db, service.id);
  const preview = buildServicePlanPreview(serviceRow);

  return {
    id: service.id,
    serviceUpdatedAt: preview.serviceUpdatedAt,
    commandPlanHash: preview.commandPlanHash,
  };
}

async function postBulk(
  body: unknown,
  authenticated = true,
): Promise<{ status: number; body: BulkBody | { error?: { code?: string } } }> {
  const response = await bulkRoute(jsonRequest("/api/services/bulk", body, authenticated));
  return { status: response.status, body: (await response.json()) as BulkBody };
}

describe("bulk service API", () => {
  it("returns one mixed outcome per requested id without rejecting the container", async () => {
    const container = createService({
      type: "container",
      config: { containerName: "web", image: "nginx:latest" },
    });
    const git = createService({ type: "git", config: gitConfig() });
    const active = createService({
      type: "git",
      config: gitConfig({ repoPath: "/srv/active" }),
      name: "active",
    });
    const activeJob = enqueueJob(db, {
      kind: "check",
      serverId: active.serverId,
      serviceId: active.id,
    });
    expect(activeJob.outcome).toBe("created");

    const response = await postBulk({
      action: "apply",
      ids: [container.id, git.id, active.id],
      confirmations: [container, git, active].map(confirmationFor),
    });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.items).toHaveLength(3);
    expect(body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: container.id,
          outcome: "unsupported",
          code: "APPLY_NOT_SUPPORTED",
        }),
        expect.objectContaining({ id: git.id, outcome: "created", jobId: expect.any(String) }),
        expect.objectContaining({ id: active.id, outcome: "skipped", jobId: activeJob.job.id }),
      ]),
    );
    expect(body.batchId).toBeTruthy();

    expect(listBatchItems(db, body.batchId as string)).toEqual([
      expect.objectContaining({
        serviceId: container.id,
        outcome: "unsupported",
        jobId: null,
        errorCode: "APPLY_NOT_SUPPORTED",
      }),
      expect.objectContaining({ serviceId: git.id, outcome: "created", jobId: expect.any(String) }),
      expect.objectContaining({ serviceId: active.id, outcome: "skipped" }),
    ]);

    const rows = listJobs(db, {}, { page: 1, pageSize: 50 }).rows;
    expect(rows).toHaveLength(2);
    const gitJob = rows.find(
      (row) => row.id === body.items.find((item) => item.id === git.id)?.jobId,
    );
    expect(gitJob?.batchId).toBe(body.batchId);
    expect(rows.find((row) => row.id === activeJob.job.id)?.batchId).toBeNull();

    const payload = parseJobPayload("apply", gitJob?.payload);
    expect(payload).toMatchObject({
      kind: "apply",
      serviceUpdatedAt: git.updatedAt,
    });
  });

  it("creates a check batch for every requested eligible service", async () => {
    const git = createService({ type: "git", config: gitConfig() });
    const compose = createService({ type: "compose", config: composeConfig, name: "web" });

    const response = await postBulk({ action: "check", ids: [git.id, compose.id] });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.batchId).toBeTruthy();
    expect(body.items).toHaveLength(2);
    expect(body.items.every((item) => item.outcome === "created")).toBe(true);
    expect(body.items.filter((item) => item.outcome === "created")).toHaveLength(2);

    const rows = listJobs(db, { batchId: body.batchId as string }, { page: 1, pageSize: 50 }).rows;
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.kind === "check")).toBe(true);
  });

  it("rejects more than 100 ids before creating any job", async () => {
    const git = createService({ type: "git", config: gitConfig() });

    const response = await postBulk({
      action: "check",
      ids: Array.from({ length: 101 }, (_, index) => (index === 0 ? git.id : `id-${index}`)),
    });

    expect(response.status).toBe(400);
    expect(listJobs(db).total).toBe(0);
  });

  it("rejects duplicate ids in one request", async () => {
    const git = createService({ type: "git", config: gitConfig() });

    const response = await postBulk({ action: "check", ids: [git.id, git.id] });

    expect(response.status).toBe(400);
    expect(listJobs(db).total).toBe(0);
  });

  it("reports stale or missing apply confirmations per item and enqueues nothing", async () => {
    const git = createService({ type: "git", config: gitConfig() });
    const stale = confirmationFor(git);

    // Any state transition bumps the snapshot version; the old preview is stale.
    setServiceState(db, git.id, "disabled");
    setServiceState(db, git.id, "enabled");

    const disabled = createService(
      {
        type: "git",
        config: gitConfig({ repoPath: "/srv/disabled" }),
      },
      "disabled",
    );

    const response = await postBulk({
      action: "apply",
      ids: [git.id, disabled.id],
      confirmations: [stale],
    });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: git.id, outcome: "failed", code: "PREVIEW_STALE" }),
        expect.objectContaining({ id: disabled.id, outcome: "skipped", code: "PREVIEW_STALE" }),
      ]),
    );
    expect(body.batchId).toBeTruthy();
    expect(listBatchItems(db, body.batchId as string).map((item) => item.outcome)).toEqual([
      "failed",
      "skipped",
    ]);
    expect(listJobs(db).total).toBe(0);
  });

  it("returns a per-item failure for unknown ids and never spreads the error to the batch", async () => {
    const git = createService({ type: "git", config: gitConfig() });

    const response = await postBulk({
      action: "check",
      ids: ["missing-service", git.id],
    });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.items).toEqual([
      { id: "missing-service", outcome: "failed", code: "NOT_FOUND" },
      expect.objectContaining({ id: git.id, outcome: "created" }),
    ]);
    expect(body.batchId).toBeTruthy();
  });

  it("returns unsupported for a container-only apply even without confirmations", async () => {
    const container = createService({
      type: "container",
      config: { containerName: "web", image: "nginx:latest" },
    });

    const response = await postBulk({ action: "apply", ids: [container.id] });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.batchId).toBeTruthy();
    expect(body.items).toEqual([
      { id: container.id, outcome: "unsupported", code: "APPLY_NOT_SUPPORTED" },
    ]);
    expect(listBatchItems(db, body.batchId as string)).toEqual([
      expect.objectContaining({
        serviceId: container.id,
        outcome: "unsupported",
        errorCode: "APPLY_NOT_SUPPORTED",
      }),
    ]);
    expect(listJobs(db).total).toBe(0);
  });

  it("returns unsupported for a missing service in an apply batch", async () => {
    const missing = createService({ type: "git", config: gitConfig() });
    setServiceState(db, missing.id, "missing");

    const response = await postBulk({ action: "apply", ids: [missing.id] });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.batchId).toBeTruthy();
    expect(body.items).toEqual([
      { id: missing.id, outcome: "unsupported", code: "APPLY_NOT_SUPPORTED" },
    ]);
    expect(listBatchItems(db, body.batchId as string)).toEqual([
      expect.objectContaining({ serviceId: missing.id, outcome: "unsupported" }),
    ]);
    expect(listJobs(db).total).toBe(0);
  });

  it("skips disabled services in a bulk check without a stale-preview code", async () => {
    const disabled = createService({ type: "git", config: gitConfig() }, "disabled");

    const response = await postBulk({ action: "check", ids: [disabled.id] });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.items).toEqual([{ id: disabled.id, outcome: "skipped" }]);
    expect(body.batchId).toBeTruthy();
    expect(listBatchItems(db, body.batchId as string)).toEqual([
      expect.objectContaining({ serviceId: disabled.id, outcome: "skipped" }),
    ]);
    expect(listJobs(db).total).toBe(0);
  });

  it("fails an eligible apply item that has no preview confirmation", async () => {
    const git = createService({ type: "git", config: gitConfig() });

    const response = await postBulk({ action: "apply", ids: [git.id] });
    const body = response.body as BulkBody;

    expect(response.status).toBe(200);
    expect(body.batchId).toBeTruthy();
    expect(body.items).toEqual([{ id: git.id, outcome: "failed", code: "PREVIEW_STALE" }]);
    expect(listBatchItems(db, body.batchId as string)).toEqual([
      expect.objectContaining({ serviceId: git.id, outcome: "failed", errorCode: "PREVIEW_STALE" }),
    ]);
    expect(listJobs(db).total).toBe(0);
  });

  it("uses a separate 20-per-minute per-IP bulk bucket", async () => {
    const git = createService({ type: "git", config: gitConfig() });

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await postBulk({ action: "check", ids: [git.id] });
      expect(response.status).toBe(200);
    }

    const blocked = await postBulk({ action: "check", ids: [git.id] });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: "RATE_LIMITED" } });

    // The mutation budget is independent and still accepts a single check.
    const single = await checkRoute(
      jsonRequest(`/api/services/${git.id}/check`, {}),
      routeContext(git.id),
    );
    expect(single.status).toBe(200);
  });

  it("requires a session and a same-origin mutation", async () => {
    const git = createService({ type: "git", config: gitConfig() });

    const unauthenticated = await postBulk({ action: "check", ids: [git.id] }, false);
    expect(unauthenticated.status).toBe(401);

    const crossOrigin = await bulkRoute(
      new NextRequest(`${BASE_URL}/api/services/bulk`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE}=${token}`,
          "content-type": "application/json",
          origin: "http://evil.local",
        },
        body: JSON.stringify({ action: "check", ids: [git.id] }),
      }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
    expect(listJobs(db).total).toBe(0);
  });
});

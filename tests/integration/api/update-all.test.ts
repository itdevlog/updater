import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as updateAllRoute } from "@/app/api/servers/[id]/update-all/route";
import { bulkRateLimiter, mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { listBatchItems, listJobs } from "@/lib/db/repositories/jobs";
import { createServer, setServerFingerprint } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  updateServiceCheck,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { servers } from "@/lib/db/schema";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import type { CheckResult } from "@/lib/domain/types";
import { parseJobPayload } from "@/lib/domain/job";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const NOW = 1_700_000_900_000;

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-update-all-"));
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
    // Ignore a double close after a failing test.
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  db.delete(servers).run();
  bulkRateLimiter.reset("admin:local");
  mutationRateLimiter.reset("admin:local");
  hostCounter = 0;
});

function request(pathname: string): NextRequest {
  return new NextRequest(`${BASE_URL}${pathname}`, {
    method: "POST",
    headers: {
      cookie: `${SESSION_COOKIE}=${token}`,
      origin: BASE_URL,
    },
  });
}

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

function createTestServer(fingerprint: string | null = `SHA256:${"d".repeat(43)}`) {
  hostCounter += 1;
  return createServer(db, {
    name: `update-all-server-${hostCounter}`,
    host: `198.51.100.${120 + hostCounter}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: fingerprint,
  });
}

function gitService(serverId: string, name: string, state: "enabled" | "disabled" = "enabled") {
  const discovered = upsertDiscoveredService(
    db,
    serverId,
    {
      type: "git",
      name,
      identifier: `/srv/${name}`,
      path: `/srv/${name}`,
      config: {
        repoPath: `/srv/${name}`,
        branch: "main",
        remote: "origin",
        buildCommand: null,
        restartCommand: "sudo -n systemctl restart 'app.service'",
        restartKind: "systemd",
        systemdUnit: "app.service",
        composeProject: null,
      },
    },
    NOW,
  ).service;

  const service = setServiceState(db, discovered.id, state);
  updateServiceCheck(
    db,
    service.id,
    {
      status: "update_available",
      currentVersion: "abc",
      availableVersion: "def",
      updateAvailable: true,
      details: {},
    },
    NOW,
  );

  return getService(db, service.id);
}

function containerService(serverId: string) {
  const discovered = upsertDiscoveredService(
    db,
    serverId,
    {
      type: "container",
      name: "web",
      identifier: "web",
      path: null,
      config: { containerName: "web", image: "nginx:latest" },
    },
    NOW,
  ).service;
  const service = setServiceState(db, discovered.id, "enabled");
  updateServiceCheck(
    db,
    service.id,
    {
      status: "update_available",
      currentVersion: "sha256:old",
      availableVersion: "sha256:new",
      updateAvailable: true,
      details: {},
    },
    NOW,
  );

  return service;
}

function upToDate(serverId: string, name: string) {
  const discovered = upsertDiscoveredService(
    db,
    serverId,
    {
      type: "git",
      name,
      identifier: `/srv/${name}`,
      path: `/srv/${name}`,
      config: {
        repoPath: `/srv/${name}`,
        branch: "main",
        remote: "origin",
        buildCommand: null,
        restartCommand: "sudo -n systemctl restart 'app.service'",
        restartKind: "systemd",
        systemdUnit: "app.service",
        composeProject: null,
      },
    },
    NOW,
  ).service;
  const service = setServiceState(db, discovered.id, "enabled");
  const check: CheckResult = {
    status: "ok",
    currentVersion: "abc",
    availableVersion: "abc",
    updateAvailable: false,
    details: {},
  };
  updateServiceCheck(db, service.id, check, NOW);

  return service;
}

describe("server update-all API", () => {
  it("queues immutable per-service applies for every available update", async () => {
    const target = createTestServer();
    const first = gitService(target.id, "first");
    const second = gitService(target.id, "second");
    const up = upToDate(target.id, "current");
    const container = containerService(target.id);
    const disabled = gitService(target.id, "disabled", "disabled");

    const response = await updateAllRoute(
      request(`/api/servers/${target.id}/update-all`),
      routeContext(target.id),
    );
    const body = (await response.json()) as {
      batchId: string | null;
      items: Array<{ id: string; outcome: string; jobId?: string; code?: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.batchId).toBeTruthy();
    expect(body.items).toHaveLength(4);
    expect(body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first.id, outcome: "created", jobId: expect.any(String) }),
        expect.objectContaining({ id: second.id, outcome: "created", jobId: expect.any(String) }),
        expect.objectContaining({ id: up.id, outcome: "skipped" }),
        expect.objectContaining({ id: container.id, outcome: "unsupported" }),
      ]),
    );

    const jobs = listJobs(db, { batchId: body.batchId as string }, { page: 1, pageSize: 50 }).rows;
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.kind === "apply")).toBe(true);

    const created = jobs.find((job) => job.serviceId === first.id);
    const payload = parseJobPayload("apply", created?.payload);
    expect(payload).toMatchObject({
      kind: "apply",
      serviceUpdatedAt: first.updatedAt,
      configSnapshot: first.config,
    });
    if (payload?.kind === "apply") {
      expect(payload.commandPlanHash).toBe(hashCommandPlan(payload.commandPlan));
      expect(payload.commandPlan.steps.length).toBeGreaterThan(0);
    }

    expect(body.items.some((item) => item.id === disabled.id)).toBe(false);
    expect(listBatchItems(db, body.batchId as string)).toHaveLength(4);
  });

  it("fails closed for an unconfirmed host key without enqueueing anything", async () => {
    const target = createTestServer(null);
    setServerFingerprint(db, target.id, null);
    gitService(target.id, "first");

    const response = await updateAllRoute(
      request(`/api/servers/${target.id}/update-all`),
      routeContext(target.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "HOST_KEY_UNCONFIRMED" } });
    expect(listJobs(db, { serverId: target.id }).total).toBe(0);
  });

  it("returns an empty batch when nothing needs an update", async () => {
    const target = createTestServer();
    upToDate(target.id, "current");

    const response = await updateAllRoute(
      request(`/api/servers/${target.id}/update-all`),
      routeContext(target.id),
    );
    const body = (await response.json()) as {
      batchId: string | null;
      items: Array<{ outcome: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.batchId).toBeTruthy();
    expect(body.items).toEqual([
      expect.objectContaining({ id: expect.any(String), outcome: "skipped" }),
    ]);
    expect(listBatchItems(db, body.batchId as string)).toEqual([
      expect.objectContaining({ outcome: "skipped" }),
    ]);
    expect(listJobs(db, { serverId: target.id }).total).toBe(0);
  });
});

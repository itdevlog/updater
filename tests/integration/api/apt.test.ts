import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as checkRoute } from "@/app/api/servers/[id]/apt/check/route";
import { POST as applyRoute } from "@/app/api/servers/[id]/apt/apply/route";
import { GET as previewRoute } from "@/app/api/servers/[id]/apt/preview/route";
import { GET as packagesRoute } from "@/app/api/servers/[id]/packages/route";
import { buildAptPlan } from "@/lib/apt";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { listJobs } from "@/lib/db/repositories/jobs";
import { replacePackageUpdates } from "@/lib/db/repositories/packages";
import { createServer, updateServer } from "@/lib/db/repositories/servers";
import { hashCommandPlan, previewFromPlan } from "@/lib/domain/command-plan";
import type { CommandPlan } from "@/lib/domain/command-plan";
import { servers } from "@/lib/db/schema";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface PreviewBody {
  preview: Array<{ command: string }>;
  commandPlan: CommandPlan;
  commandPlanHash: string;
}

interface EnqueueBody {
  outcome: "created" | "duplicate";
  job: { id: string; kind: string; status: string };
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-apt-api-"));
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
): NextRequest {
  const headers = new Headers(init.headers);
  headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  if (init.method !== undefined && init.method !== "GET") {
    headers.set("origin", BASE_URL);
  }

  return new NextRequest(`${BASE_URL}${pathname}`, { ...init, headers });
}

function jsonRequest(pathname: string, body: unknown): NextRequest {
  return request(pathname, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

function createTestServer() {
  hostCounter += 1;
  return createServer(db, {
    name: `apt-api-server-${hostCounter}`,
    host: `203.0.113.${220 + hostCounter}`,
    username: "deploy",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
  });
}

describe("apt API", () => {
  it("returns the exact preview plan and canonical hash", async () => {
    const target = createTestServer();
    const response = await previewRoute(
      request(`/api/servers/${target.id}/apt/preview`),
      routeContext(target.id),
    );
    const body = (await response.json()) as PreviewBody;
    const plan = buildAptPlan({ isRoot: false });

    expect(response.status).toBe(200);
    expect(body.preview).toEqual(previewFromPlan(plan));
    expect(body.commandPlan).toEqual(plan);
    expect(body.commandPlanHash).toBe(hashCommandPlan(plan));
  });

  it("enqueues apt_check and rejects a stale apt_apply hash without a job", async () => {
    const target = createTestServer();

    const check = await checkRoute(
      request(`/api/servers/${target.id}/apt/check`, { method: "POST" }),
      routeContext(target.id),
    );
    const checkBody = (await check.json()) as EnqueueBody;
    expect(check.status).toBe(200);
    expect(checkBody).toMatchObject({ outcome: "created", job: { kind: "apt_check" } });

    const stale = await applyRoute(
      jsonRequest(`/api/servers/${target.id}/apt/apply`, {
        commandPlanHash: "0".repeat(64),
      }),
      routeContext(target.id),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "PREVIEW_STALE" } });
    expect(listJobs(db, { serverId: target.id }).total).toBe(1);
  });

  it("enqueues apt_apply with the immutable plan and hash", async () => {
    const target = createTestServer();
    const plan = buildAptPlan({ isRoot: false });
    const hash = hashCommandPlan(plan);

    const response = await applyRoute(
      jsonRequest(`/api/servers/${target.id}/apt/apply`, { commandPlanHash: hash }),
      routeContext(target.id),
    );
    const body = (await response.json()) as EnqueueBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ outcome: "created", job: { kind: "apt_apply" } });

    const stored = listJobs(db, { serverId: target.id }).rows[0];
    expect(stored?.payload).toBeTruthy();
    expect(JSON.parse(stored?.payload ?? "{}")).toMatchObject({
      kind: "apt_apply",
      commandPlan: plan,
      commandPlanHash: hash,
    });
  });

  it("returns packages with snapshot metadata", async () => {
    const target = createTestServer();
    replacePackageUpdates(
      db,
      target.id,
      [{ package: "curl", currentVersion: "1.0", newVersion: "1.1", isSecurity: true }],
      1_000,
    );
    updateServer(db, target.id, { packagesCheckedAt: 1_000, rebootRequired: true });

    const response = await packagesRoute(
      request(`/api/servers/${target.id}/packages`),
      routeContext(target.id),
    );
    const body = (await response.json()) as {
      packages: Array<{ package: string }>;
      packagesCheckedAt: number;
      rebootRequired: boolean;
    };

    expect(response.status).toBe(200);
    expect(body.packages).toMatchObject([{ package: "curl", isSecurity: true, checkedAt: 1_000 }]);
    expect(body.packagesCheckedAt).toBe(1_000);
    expect(body.rebootRequired).toBe(true);
  });
});

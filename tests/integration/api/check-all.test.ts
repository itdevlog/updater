import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as checkAllRoute } from "@/app/api/servers/check-all/route";
import { POST as serverCheckRoute } from "@/app/api/servers/[id]/check/route";
import { POST as bulkRoute } from "@/app/api/services/bulk/route";
import { bulkRateLimiter, checkAllRateLimiter, mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { listJobs } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { servers } from "@/lib/db/schema";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface CheckAllJob {
  serverId: string;
  serverName: string;
  outcome: "created" | "skipped" | "failed";
  jobId?: string;
  code?: string;
  job?: {
    id: string;
    status: string;
    kind: string;
    serviceId: string | null;
  };
}

interface CheckAllBody {
  jobs: CheckAllJob[];
  created: number;
  skipped: number;
  failed: number;
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-check-all-api-"));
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
  checkAllRateLimiter.reset("admin:local");
  mutationRateLimiter.reset("admin:local");
  bulkRateLimiter.reset("admin:local");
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
  if (init.method !== undefined && init.method !== "GET" && !headers.has("origin")) {
    headers.set("origin", BASE_URL);
  }

  return new NextRequest(`${BASE_URL}${pathname}`, { ...init, headers });
}

function createTestServer(name?: string) {
  hostCounter += 1;
  return createServer(db, {
    name: name ?? `check-all-server-${hostCounter}`,
    host: `198.51.100.${20 + hostCounter}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"c".repeat(43)}`,
  });
}

async function postCheckAll(
  authenticated = true,
  origin = BASE_URL,
): Promise<{ status: number; body: CheckAllBody | { error?: { code?: string } } }> {
  const response = await checkAllRoute(
    request(
      "/api/servers/check-all",
      {
        method: "POST",
        headers: { origin },
      },
      authenticated,
    ),
  );

  return {
    status: response.status,
    body: (await response.json()) as CheckAllBody | { error?: { code?: string } },
  };
}

describe("POST /api/servers/check-all", () => {
  it("creates one server-wide check per server and reports created outcomes", async () => {
    const alpha = createTestServer("alpha");
    const beta = createTestServer("beta");

    const response = await postCheckAll();
    const body = response.body as CheckAllBody;

    expect(response.status).toBe(200);
    expect(body.jobs).toHaveLength(2);
    expect(body.created).toBe(2);
    expect(body.skipped).toBe(0);
    expect(body.failed).toBe(0);
    expect(body.jobs.map((item) => item.serverId).sort()).toEqual([alpha.id, beta.id].sort());
    expect(body.jobs.every((item) => item.outcome === "created")).toBe(true);
    expect(body.jobs.every((item) => typeof item.jobId === "string")).toBe(true);
    expect(body.jobs.every((item) => item.job?.kind === "check")).toBe(true);
    expect(body.jobs.every((item) => item.job?.serviceId === null)).toBe(true);

    const jobs = listJobs(db, {}, { page: 1, pageSize: 50 });
    expect(jobs.total).toBe(2);
    expect(jobs.rows.every((job) => job.kind === "check")).toBe(true);
    expect(jobs.rows.every((job) => job.serviceId === null)).toBe(true);
    expect(jobs.rows.every((job) => job.createdBy === "user")).toBe(true);
  });

  it("uses the central dedup and reports already-active servers as skipped", async () => {
    createTestServer("alpha");
    createTestServer("beta");

    const first = await postCheckAll();
    const firstBody = first.body as CheckAllBody;
    const originalIds = firstBody.jobs.map((item) => item.jobId).sort();

    const second = await postCheckAll();
    const secondBody = second.body as CheckAllBody;

    expect(second.status).toBe(200);
    expect(secondBody.jobs).toHaveLength(2);
    expect(secondBody.created).toBe(0);
    expect(secondBody.skipped).toBe(2);
    expect(secondBody.jobs.every((item) => item.outcome === "skipped")).toBe(true);
    expect(secondBody.jobs.map((item) => item.jobId).sort()).toEqual(originalIds);
    expect(listJobs(db, {}, { page: 1, pageSize: 50 }).total).toBe(2);
  });

  it("never creates apply or apt jobs", async () => {
    createTestServer("alpha");
    createTestServer("beta");

    await postCheckAll();

    const jobs = listJobs(db, {}, { page: 1, pageSize: 50 }).rows;
    expect(jobs.every((job) => job.kind === "check")).toBe(true);
    expect(jobs.some((job) => job.kind === "apply" || job.kind === "apt_apply")).toBe(false);
  });

  it("requires a session and a same-origin mutation", async () => {
    createTestServer("alpha");

    const unauthenticated = await postCheckAll(false);
    expect(unauthenticated.status).toBe(401);

    const crossOrigin = await postCheckAll(true, "https://evil.example");
    expect(crossOrigin.status).toBe(403);

    expect(listJobs(db, {}, { page: 1, pageSize: 50 }).total).toBe(0);
  });

  it("handles an empty server registry without failing", async () => {
    const response = await postCheckAll();
    const body = response.body as CheckAllBody;

    expect(response.status).toBe(200);
    expect(body).toEqual({ jobs: [], created: 0, skipped: 0, failed: 0 });
  });

  it("uses a distinct 20-per-minute per-IP bucket, not the mutation bucket", async () => {
    const server = createTestServer("alpha");

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await postCheckAll();
      expect(response.status).toBe(200);
    }

    const blocked = await postCheckAll();
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: "RATE_LIMITED" } });

    // The bulk bucket is independent from check-all even though both are 20/min.
    const bulk = await bulkRoute(
      request("/api/services/bulk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "check", ids: ["missing-service"] }),
      }),
    );
    expect(bulk.status).toBe(200);

    // The mutation bucket is independent too.
    const single = await serverCheckRoute(
      request(`/api/servers/${server.id}/check`, { method: "POST", headers: {} }),
      { params: Promise.resolve({ id: server.id }) },
    );
    expect(single.status).toBe(200);
  });
});

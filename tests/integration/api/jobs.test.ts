import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as checkRoute } from "@/app/api/servers/[id]/check/route";
import { POST as scanRoute } from "@/app/api/servers/[id]/scan/route";
import { GET as listJobsRoute } from "@/app/api/jobs/route";
import { GET as getJobRoute } from "@/app/api/jobs/[id]/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";
import { appendJobLog } from "@/lib/db/repositories/logs";
import { createServer } from "@/lib/db/repositories/servers";
import { upsertDiscoveredService } from "@/lib/db/repositories/services";
import { servers } from "@/lib/db/schema";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const NOW = 1_700_000_300_000;

let dataDir: string;
let db: Database;
let token: string;
let hostCounter = 0;

interface JobBody {
  job: {
    id: string;
    kind: string;
    serverId: string;
    serviceId: string | null;
    status: string;
    result: unknown;
  };
  outcome?: "created" | "duplicate";
}

interface JobsBody {
  jobs: JobBody["job"][];
  total: number;
  page: number;
  pageSize: number;
}

interface JobDetailBody {
  job: JobBody["job"];
  logs: {
    entries: Array<{ seq: number; stream: string; chunk: string }>;
    maxSeq: number;
    logBytes: number;
  };
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-jobs-api-"));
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
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    },
    authenticated,
  );
}

function server(name = "api-server") {
  hostCounter += 1;
  return createServer(db, {
    name,
    host: `192.0.2.${hostCounter}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:" + "e".repeat(43),
  });
}

function service(serverId: string, identifier = "demo") {
  return upsertDiscoveredService(
    db,
    serverId,
    {
      type: "compose",
      name: identifier,
      identifier,
      path: `/srv/${identifier}`,
      config: {
        projectName: identifier,
        configFiles: [`/srv/${identifier}/compose.yml`],
        workdir: `/srv/${identifier}`,
        buildServices: [],
      },
    },
    NOW,
  ).service;
}

describe("scan and check routes", () => {
  it("requires a session and a same-origin mutation", async () => {
    const target = server();

    expect(
      (
        await scanRoute(request(`/api/servers/${target.id}/scan`, { method: "POST" }, false), {
          params: Promise.resolve({ id: target.id }),
        })
      ).status,
    ).toBe(401);

    const crossOrigin = new NextRequest(`${BASE_URL}/api/servers/${target.id}/scan`, {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: "http://evil.example" },
    });
    expect(
      (await scanRoute(crossOrigin, { params: Promise.resolve({ id: target.id }) })).status,
    ).toBe(403);
  });

  it("enqueues a scan and reports the duplicate without creating another job", async () => {
    const target = server();

    const first = await scanRoute(request(`/api/servers/${target.id}/scan`, { method: "POST" }), {
      params: Promise.resolve({ id: target.id }),
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as JobBody;
    expect(firstBody).toMatchObject({
      outcome: "created",
      job: { kind: "scan", serverId: target.id, status: "queued" },
    });

    const second = await scanRoute(request(`/api/servers/${target.id}/scan`, { method: "POST" }), {
      params: Promise.resolve({ id: target.id }),
    });
    const secondBody = (await second.json()) as JobBody;
    expect(secondBody).toMatchObject({
      outcome: "duplicate",
      job: { id: firstBody.job.id },
    });
    expect(getJob(db, firstBody.job.id)?.kind).toBe("scan");
  });

  it("enqueues a server-wide check and a service-scoped check", async () => {
    const target = server();
    const demo = service(target.id);

    const wide = await checkRoute(request(`/api/servers/${target.id}/check`, { method: "POST" }), {
      params: Promise.resolve({ id: target.id }),
    });
    expect(wide.status).toBe(200);
    expect(((await wide.json()) as JobBody).job).toMatchObject({
      kind: "check",
      serverId: target.id,
      serviceId: null,
    });

    const scopedServer = server("scoped");
    const scopedService = service(scopedServer.id, "scoped");
    const scoped = await checkRoute(
      jsonRequest(`/api/servers/${scopedServer.id}/check`, { serviceId: scopedService.id }),
      { params: Promise.resolve({ id: scopedServer.id }) },
    );
    expect(scoped.status).toBe(200);
    expect(((await scoped.json()) as JobBody).job).toMatchObject({
      kind: "check",
      serverId: scopedServer.id,
      serviceId: scopedService.id,
    });

    const another = server("another");
    const foreign = await checkRoute(
      jsonRequest(`/api/servers/${another.id}/check`, { serviceId: demo.id }),
      { params: Promise.resolve({ id: another.id }) },
    );
    expect(foreign.status).toBe(400);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await scanRoute(request("/api/servers/missing/scan", { method: "POST" }), {
      params: Promise.resolve({ id: "missing" }),
    });
    expect(response.status).toBe(404);
  });
});

describe("jobs API", () => {
  it("lists jobs with filters and 50/100 pagination", async () => {
    const first = server("first");
    const second = server("second");
    const scan = await scanRoute(request(`/api/servers/${first.id}/scan`, { method: "POST" }), {
      params: Promise.resolve({ id: first.id }),
    });
    const scanBody = (await scan.json()) as JobBody;
    const check = await checkRoute(request(`/api/servers/${second.id}/check`, { method: "POST" }), {
      params: Promise.resolve({ id: second.id }),
    });
    const checkBody = (await check.json()) as JobBody;

    const listed = await listJobsRoute(request(`/api/jobs?status=queued&page=1&pageSize=50`));
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as JobsBody;
    expect(body).toMatchObject({ total: 2, page: 1, pageSize: 50 });
    expect(body.jobs.map((job) => job.id)).toEqual(
      expect.arrayContaining([scanBody.job.id, checkBody.job.id]),
    );

    const scans = await listJobsRoute(request(`/api/jobs?kind=scan`));
    const scansBody = (await scans.json()) as JobsBody;
    expect(scansBody.jobs).toHaveLength(1);
    expect(scansBody.jobs[0]?.id).toBe(scanBody.job.id);

    const byServer = await listJobsRoute(request(`/api/jobs?serverId=${second.id}`));
    expect(((await byServer.json()) as JobsBody).jobs).toHaveLength(1);

    expect((await listJobsRoute(request(`/api/jobs?pageSize=10`))).status).toBe(400);
    expect((await listJobsRoute(request(`/api/jobs?page=0`))).status).toBe(400);
  });

  it("returns the job and its stored logs, or 404", async () => {
    const target = server();
    const response = await scanRoute(
      request(`/api/servers/${target.id}/scan`, { method: "POST" }),
      {
        params: Promise.resolve({ id: target.id }),
      },
    );
    const { job } = (await response.json()) as JobBody;
    appendJobLog(db, job.id, { stream: "stdout", chunk: "hello\n", createdAt: NOW });

    const detail = await getJobRoute(request(`/api/jobs/${job.id}`), {
      params: Promise.resolve({ id: job.id }),
    });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as JobDetailBody;
    expect(body.job).toMatchObject({ id: job.id, kind: "scan" });
    expect(body.logs).toMatchObject({
      maxSeq: 1,
      logBytes: Buffer.byteLength("hello\n", "utf8"),
    });
    expect(body.logs.entries).toEqual([
      expect.objectContaining({ seq: 1, stream: "stdout", chunk: "hello\n" }),
    ]);

    expect(
      (
        await getJobRoute(request(`/api/jobs/missing`), {
          params: Promise.resolve({ id: "missing" }),
        })
      ).status,
    ).toBe(404);
  });
});

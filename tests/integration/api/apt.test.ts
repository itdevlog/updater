import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { POST as APT_APPLY } from "@/app/api/servers/[id]/apt/apply/route";
import { POST as APT_CHECK } from "@/app/api/servers/[id]/apt/check/route";
import { GET as APT_PREVIEW } from "@/app/api/servers/[id]/apt/preview/route";
import { GET as PACKAGES } from "@/app/api/servers/[id]/packages/route";
import type { Database } from "@/lib/db/client";
import { createJob, listJobs } from "@/lib/db/repositories/jobs";
import { replacePackageUpdates } from "@/lib/db/repositories/packages";
import { createServer, listServers } from "@/lib/db/repositories/servers";

import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";
const NOW = 4_500;

function db(): Database {
  return state.db as Database;
}

function createRequest(
  url: string,
  options: { method?: string; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = { host: "updater.local" };
  if (options.origin !== null) {
    headers.origin = options.origin ?? ORIGIN;
  }
  return new Request(`${ORIGIN}${url}`, {
    method: options.method ?? "POST",
    headers,
  });
}

function context(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function createTestServer() {
  return createServer(db(), {
    name: "vps-1",
    host: "192.0.2.10",
    username: "deploy",
    keyFile: "id_ed25519",
    hostKeyFingerprint: "SHA256:abc",
  });
}

beforeEach(() => {
  state.db = createTestDb();
});

describe("POST /api/servers/[id]/apt/check", () => {
  it("queues an apt_check job", async () => {
    const server = createTestServer();

    const response = await APT_CHECK(
      createRequest(`/api/servers/${server.id}/apt/check`),
      context(server.id),
    );
    const body = (await response.json()) as {
      job: { id: string; kind: string; serverId: string; createdBy: string };
    };

    expect(response.status).toBe(202);
    expect(body.job).toMatchObject({
      kind: "apt_check",
      serverId: server.id,
      createdBy: "user",
    });
    expect(listJobs(db()).rows[0]).toMatchObject({
      id: body.job.id,
      status: "queued",
      kind: "apt_check",
    });
  });

  it("rejects a duplicate while a job is active for the server", async () => {
    const server = createTestServer();
    createJob(db(), { kind: "apt_check", serverId: server.id });

    const response = await APT_CHECK(
      createRequest(`/api/servers/${server.id}/apt/check`),
      context(server.id),
    );

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toHaveLength(1);
  });

  it("rejects a cross-origin request and creates no job", async () => {
    const server = createTestServer();

    const response = await APT_CHECK(
      createRequest(`/api/servers/${server.id}/apt/check`, { origin: "http://evil.example" }),
      context(server.id),
    );

    expect(response.status).toBe(403);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await APT_CHECK(
      createRequest("/api/servers/missing/apt/check"),
      context("missing"),
    );

    expect(response.status).toBe(404);
    expect(listJobs(db()).rows).toEqual([]);
  });
});

describe("POST /api/servers/[id]/apt/apply", () => {
  it("queues an apt_apply job", async () => {
    const server = createTestServer();

    const response = await APT_APPLY(
      createRequest(`/api/servers/${server.id}/apt/apply`),
      context(server.id),
    );
    const body = (await response.json()) as { job: { id: string; kind: string; serverId: string } };

    expect(response.status).toBe(202);
    expect(body.job).toMatchObject({ kind: "apt_apply", serverId: server.id });
    expect(listJobs(db()).rows[0]).toMatchObject({
      id: body.job.id,
      status: "queued",
      kind: "apt_apply",
    });
  });

  it("rejects a duplicate apply while any job is active for the server", async () => {
    const server = createTestServer();
    createJob(db(), { kind: "apt_check", serverId: server.id });

    const response = await APT_APPLY(
      createRequest(`/api/servers/${server.id}/apt/apply`),
      context(server.id),
    );

    expect(response.status).toBe(409);
    expect(listJobs(db()).rows).toHaveLength(1);
  });

  it("rejects a cross-origin apply and creates no job", async () => {
    const server = createTestServer();

    const response = await APT_APPLY(
      createRequest(`/api/servers/${server.id}/apt/apply`, { origin: "http://evil.example" }),
      context(server.id),
    );

    expect(response.status).toBe(403);
    expect(listJobs(db()).rows).toEqual([]);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await APT_APPLY(
      createRequest("/api/servers/missing/apt/apply"),
      context("missing"),
    );

    expect(response.status).toBe(404);
    expect(listJobs(db()).rows).toEqual([]);
  });
});

describe("GET /api/servers/[id]/apt/preview", () => {
  it("returns the apt commands with config-file safety flags", async () => {
    const server = createTestServer();

    const response = await APT_PREVIEW(
      createRequest(`/api/servers/${server.id}/apt/preview`, { method: "GET" }),
      context(server.id),
    );
    const body = (await response.json()) as { preview: Array<{ label: string; command: string }> };
    const commands = body.preview.map((item) => item.command).join(" ");

    expect(response.status).toBe(200);
    expect(commands).toContain("sudo -n env DEBIAN_FRONTEND=noninteractive");
    expect(commands).toContain("--force-confdef");
    expect(commands).toContain("--force-confold");
    expect(commands).not.toContain("dist-upgrade");
    expect(commands).not.toContain("autoremove");
  });

  it("omits sudo when the server SSH user is root", async () => {
    const server = createServer(db(), {
      name: "root-vps",
      host: "192.0.2.11",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: "SHA256:def",
    });

    const response = await APT_PREVIEW(
      createRequest(`/api/servers/${server.id}/apt/preview`, { method: "GET" }),
      context(server.id),
    );
    const body = (await response.json()) as { preview: Array<{ command: string }> };

    expect(response.status).toBe(200);
    expect(body.preview.every((item) => !item.command.includes("sudo -n"))).toBe(true);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await APT_PREVIEW(
      createRequest("/api/servers/missing/apt/preview", { method: "GET" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

describe("GET /api/servers/[id]/packages", () => {
  it("returns the stored package updates sorted by name", async () => {
    const server = createTestServer();
    replacePackageUpdates(
      db(),
      server.id,
      [
        { package: "vim", currentVersion: "2.0", newVersion: "2.1" },
        { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: true },
      ],
      NOW,
    );

    const response = await PACKAGES(
      createRequest(`/api/servers/${server.id}/packages`, { method: "GET" }),
      context(server.id),
    );
    const body = (await response.json()) as {
      packages: Array<{ package: string; isSecurity: boolean; checkedAt: number }>;
    };

    expect(response.status).toBe(200);
    expect(body.packages.map((row) => row.package)).toEqual(["curl", "vim"]);
    expect(body.packages[0]).toMatchObject({ isSecurity: true, checkedAt: NOW });
  });

  it("returns an empty list for a server without package updates", async () => {
    const server = listServers(db())[0] ?? createTestServer();

    const response = await PACKAGES(
      createRequest(`/api/servers/${server.id}/packages`, { method: "GET" }),
      context(server.id),
    );
    const body = (await response.json()) as { packages: unknown[] };

    expect(response.status).toBe(200);
    expect(body.packages).toEqual([]);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await PACKAGES(
      createRequest("/api/servers/missing/packages", { method: "GET" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

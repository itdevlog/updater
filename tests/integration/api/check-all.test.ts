import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

import { POST as POST_CHECK_ALL } from "@/app/api/servers/check-all/route";
import type { Database } from "@/lib/db/client";
import { createJob, listJobs } from "@/lib/db/repositories/jobs";
import { createServer, updateServerDiscovery } from "@/lib/db/repositories/servers";

import { createTestDb } from "../../helpers/db";

const ORIGIN = "http://updater.local";

function db(): Database {
  return state.db as Database;
}

function createRequest(options: { origin?: string | null } = {}): Request {
  const headers: Record<string, string> = { host: "updater.local" };
  if (options.origin !== null) {
    headers.origin = options.origin ?? ORIGIN;
  }

  return new Request(`${ORIGIN}/api/servers/check-all`, { method: "POST", headers });
}

function addServer(name: string, aptAvailable: boolean): ReturnType<typeof createServer> {
  const server = createServer(db(), {
    name,
    host: `192.0.2.${name === "alpha" ? 10 : 11}`,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${name}`,
  });
  updateServerDiscovery(db(), server.id, { aptAvailable });
  return server;
}

beforeEach(() => {
  state.db = createTestDb();
});

describe("POST /api/servers/check-all", () => {
  it("creates a check for every server and an apt_check only where apt is available", async () => {
    const alpha = addServer("alpha", true);
    const beta = addServer("beta", false);

    const response = await POST_CHECK_ALL(createRequest());
    const body = (await response.json()) as {
      batchId: string;
      jobs: Array<{
        id: string;
        kind: string;
        serverId: string;
        batchId: string;
        createdBy: string;
      }>;
      skipped: { check: number; aptCheck: number };
    };

    expect(response.status).toBe(202);
    expect(body.jobs.length).toBeGreaterThanOrEqual(2);
    expect(body.jobs).toHaveLength(3);
    expect(body.batchId).toBeTruthy();
    expect(body.jobs.every((job) => job.batchId === body.batchId)).toBe(true);
    expect(body.jobs.every((job) => job.createdBy === "user")).toBe(true);

    const kindsFor = (serverId: string) =>
      body.jobs
        .filter((job) => job.serverId === serverId)
        .map((job) => job.kind)
        .sort();

    expect(kindsFor(alpha.id)).toEqual(["apt_check", "check"]);
    expect(kindsFor(beta.id)).toEqual(["check"]);
    expect(body.skipped).toEqual({ check: 0, aptCheck: 0 });
    expect(listJobs(db(), { batchId: body.batchId }).total).toBe(3);
  });

  it("skips servers that already have an active same-kind job", async () => {
    const alpha = addServer("alpha", true);
    const beta = addServer("beta", true);

    const activeCheck = createJob(db(), { kind: "check", serverId: alpha.id });
    const activeApt = createJob(db(), { kind: "apt_check", serverId: beta.id });

    const response = await POST_CHECK_ALL(createRequest());
    const body = (await response.json()) as {
      jobs: Array<{ kind: string; serverId: string }>;
      skipped: { check: number; aptCheck: number };
    };

    expect(response.status).toBe(202);
    expect(body.jobs).toHaveLength(2);
    expect(body.jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "apt_check", serverId: alpha.id }),
        expect.objectContaining({ kind: "check", serverId: beta.id }),
      ]),
    );
    expect(body.skipped).toEqual({ check: 1, aptCheck: 1 });

    // The pre-existing active jobs are still the only ones of their kind.
    expect(listJobs(db(), { kind: "check", serverId: alpha.id }).total).toBe(1);
    expect(listJobs(db(), { kind: "apt_check", serverId: beta.id }).total).toBe(1);
    expect(listJobs(db(), { kind: "apt_check", serverId: alpha.id }).total).toBe(1);
    expect(listJobs(db(), { kind: "check", serverId: beta.id }).total).toBe(1);
    expect(activeCheck.status).toBe("queued");
    expect(activeApt.status).toBe("queued");
  });

  it("rejects cross-origin requests without creating jobs", async () => {
    addServer("alpha", true);

    const response = await POST_CHECK_ALL(createRequest({ origin: "http://evil.example" }));

    expect(response.status).toBe(403);
    expect(listJobs(db()).total).toBe(0);
  });

  it("returns an empty batch when no servers exist", async () => {
    const response = await POST_CHECK_ALL(createRequest());
    const body = (await response.json()) as { batchId: string; jobs: unknown[] };

    expect(response.status).toBe(202);
    expect(body.batchId).toBeTruthy();
    expect(body.jobs).toEqual([]);
  });
});

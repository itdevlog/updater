import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => state.db,
  };
});

vi.mock("@/lib/ssh/connection", () => ({
  probeServer: vi.fn(),
}));

import { DELETE, GET, PATCH } from "@/app/api/servers/[id]/route";
import { POST as CONFIRM } from "@/app/api/servers/[id]/confirm/route";
import { POST as PROBE_EXISTING } from "@/app/api/servers/[id]/probe/route";
import { GET as LIST, POST } from "@/app/api/servers/route";
import { POST as PROBE_NEW } from "@/app/api/servers/probe/route";
import { createTestDb } from "../../helpers/db";
import type { Database } from "@/lib/db/client";
import { createServer, getServer, listServers } from "@/lib/db/repositories/servers";
import { jobs, services } from "@/lib/db/schema";
import { probeServer } from "@/lib/ssh/connection";

const ORIGIN = "http://updater.local";

const originalEnv = {
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  SESSION_SECRET: process.env.SESSION_SECRET,
  KEYS_DIR: process.env.KEYS_DIR,
};

const valid = {
  name: "vps-1",
  host: "192.0.2.10",
  port: 22,
  username: "root",
  keyFile: "id_ed25519",
  hostKeyFingerprint: "SHA256:abc",
  tags: ["prod"],
};

function restoreEnv(key: keyof typeof originalEnv): void {
  const value = originalEnv[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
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

function db(): Database {
  return state.db as Database;
}

const probeMock = vi.mocked(probeServer);

beforeEach(() => {
  state.db = createTestDb();
  process.env.ADMIN_PASSWORD = "123456789012";
  process.env.SESSION_SECRET = "s".repeat(32);
  process.env.KEYS_DIR = path.join(tmpdir(), "updater-api-keys");
  probeMock.mockReset();
  probeMock.mockResolvedValue({ fingerprint: "SHA256:probed" });
});

afterAll(() => {
  restoreEnv("ADMIN_PASSWORD");
  restoreEnv("SESSION_SECRET");
  restoreEnv("KEYS_DIR");
});

describe("GET /api/servers", () => {
  it("returns servers sorted by name ascending", async () => {
    createServer(db(), { ...valid, name: "zulu", host: "192.0.2.11" });
    createServer(db(), { ...valid, name: "alpha", host: "192.0.2.12" });

    const response = await LIST(createRequest("/api/servers"));
    const body = (await response.json()) as { servers: Array<{ name: string }> };

    expect(response.status).toBe(200);
    expect(body.servers.map((server) => server.name)).toEqual(["alpha", "zulu"]);
  });

  it("filters by search query and tag", async () => {
    createServer(db(), { ...valid, name: "alpha", host: "alpha.example.com", tags: ["prod"] });
    createServer(db(), { ...valid, name: "beta", host: "beta.example.com", tags: ["staging"] });

    const byName = await LIST(createRequest("/api/servers?q=alp"));
    expect(((await byName.json()) as { servers: unknown[] }).servers).toHaveLength(1);

    const byHost = await LIST(createRequest("/api/servers?q=beta.example"));
    expect(((await byHost.json()) as { servers: unknown[] }).servers).toHaveLength(1);

    const byTag = await LIST(createRequest("/api/servers?tag=staging"));
    const byTagBody = (await byTag.json()) as { servers: Array<{ name: string }> };
    expect(byTagBody.servers.map((server) => server.name)).toEqual(["beta"]);
  });
});

describe("POST /api/servers", () => {
  it("rejects a request without an Origin header", async () => {
    const response = await POST(createRequest("/api/servers", valid, { origin: null }));

    expect(response.status).toBe(403);
    expect(listServers(db())).toEqual([]);
  });

  it("rejects a missing fingerprint and does not persist anything", async () => {
    const response = await POST(
      createRequest("/api/servers", { ...valid, hostKeyFingerprint: undefined }),
    );

    expect(response).toMatchObject({ status: 400 });
    expect(listServers(db())).toEqual([]);
  });

  it("rejects an invalid host", async () => {
    const response = await POST(createRequest("/api/servers", { ...valid, host: "bad host" }));

    expect(response.status).toBe(400);
    expect(listServers(db())).toEqual([]);
  });

  it("creates a server only with a confirmed fingerprint", async () => {
    const response = await POST(createRequest("/api/servers", valid));
    const body = (await response.json()) as { server: { id: string; hostKeyFingerprint: string } };

    expect(response.status).toBe(201);
    expect(body.server.hostKeyFingerprint).toBe("SHA256:abc");
    expect(getServer(db(), body.server.id)?.name).toBe("vps-1");
  });

  it("rejects a duplicate host, port and username", async () => {
    createServer(db(), valid);

    const response = await POST(createRequest("/api/servers", { ...valid, name: "duplicate" }));

    expect(response.status).toBe(409);
  });
});

describe("GET /api/servers/[id]", () => {
  it("returns a server and 404 for an unknown id", async () => {
    const server = createServer(db(), valid);

    const found = await GET(createRequest(`/api/servers/${server.id}`), context(server.id));
    expect(found.status).toBe(200);

    const missing = await GET(createRequest("/api/servers/missing"), context("missing"));
    expect(missing.status).toBe(404);
  });
});

describe("PATCH /api/servers/[id]", () => {
  it("updates editable fields and keeps the fingerprint", async () => {
    const server = createServer(db(), valid);

    const response = await PATCH(
      createRequest(
        `/api/servers/${server.id}`,
        { name: "renamed", tags: ["eu"] },
        { method: "PATCH" },
      ),
      context(server.id),
    );
    const body = (await response.json()) as {
      server: { name: string; tags: string[]; hostKeyFingerprint: string };
      requiresFingerprint: boolean;
    };

    expect(response.status).toBe(200);
    expect(body.requiresFingerprint).toBe(false);
    expect(body.server.name).toBe("renamed");
    expect(body.server.tags).toEqual(["eu"]);
    expect(body.server.hostKeyFingerprint).toBe("SHA256:abc");
  });

  it("resets the fingerprint when the host changes", async () => {
    const server = createServer(db(), valid);

    const response = await PATCH(
      createRequest(
        `/api/servers/${server.id}`,
        { host: "192.0.2.99", hostKeyFingerprint: "SHA256:ignored" },
        { method: "PATCH" },
      ),
      context(server.id),
    );
    const body = (await response.json()) as {
      server: { host: string; hostKeyFingerprint: string | null; tags: string[] };
      requiresFingerprint: boolean;
    };

    expect(body.requiresFingerprint).toBe(true);
    expect(body.server.hostKeyFingerprint).toBeNull();
    expect(body.server.tags).toEqual(["prod"]);
    expect(getServer(db(), server.id)?.hostKeyFingerprint).toBeNull();
  });

  it("resets the fingerprint when the port changes", async () => {
    const server = createServer(db(), valid);

    const response = await PATCH(
      createRequest(`/api/servers/${server.id}`, { port: 2222 }, { method: "PATCH" }),
      context(server.id),
    );
    const body = (await response.json()) as { requiresFingerprint: boolean };

    expect(body.requiresFingerprint).toBe(true);
    expect(getServer(db(), server.id)?.hostKeyFingerprint).toBeNull();
  });

  it("does not reset the fingerprint when only the username changes", async () => {
    const server = createServer(db(), valid);

    const response = await PATCH(
      createRequest(`/api/servers/${server.id}`, { username: "deploy" }, { method: "PATCH" }),
      context(server.id),
    );
    const body = (await response.json()) as { requiresFingerprint: boolean };

    expect(body.requiresFingerprint).toBe(false);
    expect(getServer(db(), server.id)?.hostKeyFingerprint).toBe("SHA256:abc");
  });

  it("returns 404 for an unknown server", async () => {
    const response = await PATCH(
      createRequest("/api/servers/missing", { name: "x" }, { method: "PATCH" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });

  it("rejects a cross-origin patch", async () => {
    const server = createServer(db(), valid);

    const response = await PATCH(
      createRequest(
        `/api/servers/${server.id}`,
        { name: "x" },
        { method: "PATCH", origin: "http://evil.example" },
      ),
      context(server.id),
    );

    expect(response.status).toBe(403);
  });
});

describe("POST /api/servers/[id]/confirm", () => {
  it("stores the confirmed fingerprint", async () => {
    const server = createServer(db(), { ...valid, hostKeyFingerprint: null });

    const response = await CONFIRM(
      createRequest(`/api/servers/${server.id}/confirm`, { hostKeyFingerprint: "SHA256:new" }),
      context(server.id),
    );
    const body = (await response.json()) as { server: { hostKeyFingerprint: string } };

    expect(response.status).toBe(200);
    expect(body.server.hostKeyFingerprint).toBe("SHA256:new");
    expect(getServer(db(), server.id)?.hostKeyFingerprint).toBe("SHA256:new");
  });

  it("rejects an invalid fingerprint", async () => {
    const server = createServer(db(), valid);

    const response = await CONFIRM(
      createRequest(`/api/servers/${server.id}/confirm`, { hostKeyFingerprint: "" }),
      context(server.id),
    );

    expect(response.status).toBe(400);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await CONFIRM(
      createRequest("/api/servers/missing/confirm", { hostKeyFingerprint: "SHA256:new" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });
});

describe("probe routes", () => {
  it("probes a new server without persisting it", async () => {
    const response = await PROBE_NEW(
      createRequest("/api/servers/probe", {
        host: "192.0.2.10",
        port: 22,
        username: "root",
        keyFile: "id_ed25519",
      }),
    );
    const body = (await response.json()) as { fingerprint: string };

    expect(response.status).toBe(200);
    expect(body.fingerprint).toBe("SHA256:probed");
    expect(listServers(db())).toEqual([]);
    expect(probeMock).toHaveBeenCalledWith(
      { host: "192.0.2.10", port: 22, username: "root", keyFile: "id_ed25519" },
      { keysDir: process.env.KEYS_DIR },
    );
  });

  it("probes an existing server without changing its fingerprint", async () => {
    const server = createServer(db(), valid);

    const response = await PROBE_EXISTING(
      createRequest(`/api/servers/${server.id}/probe`, {}),
      context(server.id),
    );
    const body = (await response.json()) as { fingerprint: string };

    expect(response.status).toBe(200);
    expect(body.fingerprint).toBe("SHA256:probed");
    expect(getServer(db(), server.id)?.hostKeyFingerprint).toBe("SHA256:abc");
  });

  it("validates the probe payload", async () => {
    const response = await PROBE_NEW(
      createRequest("/api/servers/probe", {
        host: "bad host",
        port: 22,
        username: "root",
        keyFile: "id_ed25519",
      }),
    );

    expect(response.status).toBe(400);
    expect(probeMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/servers/[id]", () => {
  it("cascades services and jobs", async () => {
    const server = createServer(db(), valid);
    const service = db()
      .insert(services)
      .values({ serverId: server.id, type: "systemd", name: "demo", identifier: "demo.service" })
      .returning()
      .get();
    db().insert(jobs).values({ kind: "check", serverId: server.id, serviceId: service?.id }).run();

    const response = await DELETE(
      createRequest(`/api/servers/${server.id}`, undefined, { method: "DELETE" }),
      context(server.id),
    );

    expect(response.status).toBe(200);
    expect(getServer(db(), server.id)).toBeUndefined();
    expect(db().select().from(services).where(eq(services.serverId, server.id)).all()).toEqual([]);
    expect(db().select().from(jobs).where(eq(jobs.serverId, server.id)).all()).toEqual([]);
  });

  it("returns 404 for an unknown server", async () => {
    const response = await DELETE(
      createRequest("/api/servers/missing", undefined, { method: "DELETE" }),
      context("missing"),
    );

    expect(response.status).toBe(404);
  });

  it("rejects a cross-origin delete", async () => {
    const server = createServer(db(), valid);

    const response = await DELETE(
      createRequest(`/api/servers/${server.id}`, undefined, {
        method: "DELETE",
        origin: "http://evil.example",
      }),
      context(server.id),
    );

    expect(response.status).toBe(403);
    expect(getServer(db(), server.id)).toBeDefined();
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { nanoid } from "nanoid";
import { utils } from "ssh2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as listServersRoute, POST as createServerRoute } from "@/app/api/servers/route";
import {
  DELETE as deleteServerRoute,
  GET as getServerRoute,
  PATCH as patchServerRoute,
} from "@/app/api/servers/[id]/route";
import { POST as confirmServerRoute } from "@/app/api/servers/[id]/confirm/route";
import { POST as probeServerRoute } from "@/app/api/servers/[id]/probe/route";
import { POST as probeRoute } from "@/app/api/servers/probe/route";
import { mutationRateLimiter, probeRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { createServer, getServer, updateServerStatus } from "@/lib/db/repositories/servers";
import { jobLogs, jobs, packageUpdates, servers, services } from "@/lib/db/schema";
import { uploadKey } from "@/lib/ssh/key-store";
import { startMockSshServer, type MockSshServer } from "../../helpers/ssh-server";

const SECRET = "s".repeat(32);
const ENCRYPTION_SECRET = "k".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

let dataDir: string;
let keysDir: string;
let db: Database;
let token: string;
let ssh: MockSshServer | undefined;

interface ServerBody {
  server: {
    id: string;
    name: string;
    host: string;
    port: number;
    username: string;
    keyFile: string;
    hostKeyFingerprint: string | null;
    tags: string[];
  };
}

interface ServersBody {
  servers: ServerBody["server"][];
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-servers-api-"));
  keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  let privateKey = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = utils.generateKeyPairSync("ed25519").private;
    if (!(utils.parseKey(candidate) instanceof Error)) {
      privateKey = candidate;
      break;
    }
  }
  if (privateKey.length === 0) {
    throw new Error("Failed to generate a client key");
  }
  fs.writeFileSync(path.join(keysDir, "id_ed25519"), privateKey, { mode: 0o600 });
  fs.chmodSync(path.join(keysDir, "id_ed25519"), 0o600);

  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.KEY_ENCRYPTION_SECRET = ENCRYPTION_SECRET;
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
  probeRateLimiter.reset("local");
  mutationRateLimiter.reset("admin:local");
});

afterEach(async () => {
  if (ssh !== undefined) {
    await ssh.close();
    ssh = undefined;
  }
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

async function startServer(): Promise<MockSshServer> {
  ssh = await startMockSshServer({
    handler: (command) => {
      if (command.includes("id -u")) {
        return { stdout: "0\n", code: 0 };
      }

      return { stdout: "unexpected command", code: 1 };
    },
  });

  return ssh;
}

async function probeHost(port: number): Promise<string> {
  const response = await probeRoute(
    jsonRequest("/api/servers/probe", {
      host: "127.0.0.1",
      port,
      username: "root",
    }),
  );

  expect(response.status).toBe(200);
  return ((await response.json()) as { fingerprint: string }).fingerprint;
}

function insertServer(overrides: Partial<Parameters<typeof createServer>[1]> = {}) {
  return createServer(db, {
    name: "existing",
    host: "127.0.0.1",
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
    tags: ["prod"],
    ...overrides,
  });
}

describe("server probe API", () => {
  it("returns the host fingerprint without authentication, commands or persistence", async () => {
    const server = await startServer();

    const response = await probeRoute(
      jsonRequest("/api/servers/probe", {
        host: "127.0.0.1",
        port: server.port,
        username: "root",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ fingerprint: server.fingerprint });
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
    expect(db.select().from(servers).all()).toEqual([]);
  });

  it("requires a session and a same-origin request", async () => {
    const server = await startServer();
    const body = { host: "127.0.0.1", port: server.port, username: "root" };

    const unauthenticated = await probeRoute(jsonRequest("/api/servers/probe", body, false));
    expect(unauthenticated.status).toBe(401);

    const crossOrigin = await probeRoute(
      new NextRequest(`${BASE_URL}/api/servers/probe`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE}=${token}`,
          "content-type": "application/json",
          origin: "http://evil.local",
        },
        body: JSON.stringify(body),
      }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
    expect(server.authAttempts).toBe(0);
  });

  it("uses a separate 20-requests-per-minute per-IP probe budget", async () => {
    const server = await startServer();
    const body = {
      host: "127.0.0.1",
      port: server.port,
      username: "root",
    };

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await probeRoute(jsonRequest("/api/servers/probe", body));
      expect(response.status).toBe(200);
    }

    const blocked = await probeRoute(jsonRequest("/api/servers/probe", body));
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });

    // The mutation budget is independent: an invalid create is still a validation
    // error, not a rate-limit error.
    const create = await createServerRoute(
      jsonRequest("/api/servers", {
        name: "x",
        host: "127.0.0.1",
        port: server.port,
        username: "root",
        keyFile: "id_ed25519",
      }),
    );
    expect(create.status).toBe(400);
  });
});

describe("server create API", () => {
  it("rejects a create without an explicitly supplied confirmed fingerprint", async () => {
    const server = await startServer();

    const response = await createServerRoute(
      jsonRequest("/api/servers", {
        name: "prod",
        host: "127.0.0.1",
        port: server.port,
        username: "root",
        keyFile: "id_ed25519",
        tags: ["prod"],
        hostKeyFingerprint: undefined,
      }),
    );

    expect(response.status).toBe(400);
    expect(db.select().from(servers).all()).toEqual([]);
    expect(server.commands).toEqual([]);
  });

  it("authenticates with the confirmed fingerprint before persisting the server", async () => {
    const server = await startServer();
    const fingerprint = await probeHost(server.port);

    const response = await createServerRoute(
      jsonRequest("/api/servers", {
        name: "prod-1",
        host: "127.0.0.1",
        port: server.port,
        username: "root",
        keyFile: "id_ed25519",
        tags: ["prod", "eu"],
        hostKeyFingerprint: fingerprint,
      }),
    );
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({
      name: "prod-1",
      host: "127.0.0.1",
      port: server.port,
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: fingerprint,
      tags: ["prod", "eu"],
    });
    expect(getServer(db, body.server.id)?.hostKeyFingerprint).toBe(fingerprint);
    expect(server.authAttempts).toBeGreaterThan(0);
    expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);
  });

  it("authenticates a server with an encrypted key stored through the key metadata", async () => {
    const server = await startServer();
    const keyFile = `encrypted-${nanoid(8)}`;
    const passphrase = "stored-passphrase";
    uploadKey(db, keysDir, ENCRYPTION_SECRET, {
      name: keyFile,
      privateKey: utils.generateKeyPairSync("ed25519", {
        passphrase,
        cipher: "aes256-ctr",
        rounds: 16,
      }).private,
      passphrase,
    });
    const fingerprint = await probeHost(server.port);

    const response = await createServerRoute(
      jsonRequest("/api/servers", {
        name: "encrypted-server",
        host: "127.0.0.1",
        port: server.port,
        username: "root",
        keyFile,
        hostKeyFingerprint: fingerprint,
      }),
    );

    expect(response.status).toBe(200);
    expect(server.authAttempts).toBeGreaterThan(0);
    expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);
    expect(getServer(db, ((await response.json()) as ServerBody).server.id)?.keyFile).toBe(keyFile);
  });

  it("confirms a stored server with an encrypted key", async () => {
    const server = await startServer();
    const keyFile = `confirm-${nanoid(8)}`;
    const passphrase = "confirm-passphrase";
    uploadKey(db, keysDir, ENCRYPTION_SECRET, {
      name: keyFile,
      privateKey: utils.generateKeyPairSync("ed25519", {
        passphrase,
        cipher: "aes256-ctr",
        rounds: 16,
      }).private,
      passphrase,
    });
    const row = insertServer({
      name: "confirm-encrypted",
      port: server.port,
      keyFile,
      hostKeyFingerprint: server.fingerprint,
    });

    const response = await confirmServerRoute(
      jsonRequest(`/api/servers/${row.id}/confirm`, {
        hostKeyFingerprint: server.fingerprint,
      }),
      routeContext(row.id),
    );

    expect(response.status).toBe(200);
    expect(getServer(db, row.id)).toMatchObject({
      hostKeyFingerprint: server.fingerprint,
      status: "online",
    });
    expect(server.authAttempts).toBeGreaterThan(0);
    expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);
  });

  it("returns HOST_KEY_MISMATCH without persistence or remote commands when the key changed after probe", async () => {
    const server = await startServer();
    const probedFingerprint = await probeHost(server.port);
    await server.rotateHostKey();

    expect(server.fingerprint).not.toBe(probedFingerprint);

    const response = await createServerRoute(
      jsonRequest("/api/servers", {
        name: "prod-1",
        host: "127.0.0.1",
        port: server.port,
        username: "root",
        keyFile: "id_ed25519",
        hostKeyFingerprint: probedFingerprint,
      }),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "HOST_KEY_MISMATCH" } });
    expect(db.select().from(servers).all()).toEqual([]);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("rejects a key file outside KEYS_DIR without touching SSH", async () => {
    const server = await startServer();
    const fingerprint = await probeHost(server.port);

    const response = await createServerRoute(
      jsonRequest("/api/servers", {
        name: "prod-1",
        host: "127.0.0.1",
        port: server.port,
        username: "root",
        keyFile: "../outside",
        hostKeyFingerprint: fingerprint,
      }),
    );

    expect(response.status).toBe(400);
    expect(db.select().from(servers).all()).toEqual([]);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("rejects a hostKeyFingerprint on PATCH", async () => {
    const server = insertServer();
    const context = routeContext(server.id);

    const response = await patchServerRoute(
      request(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "renamed", hostKeyFingerprint: "SHA256:abc" }),
      }),
      context,
    );

    expect(response.status).toBe(400);
    expect(getServer(db, server.id)?.name).toBe("existing");
  });
});

describe("server list and detail API", () => {
  it("lists servers with tags decoded into an array", async () => {
    insertServer({ tags: ["prod", "eu"] });

    const response = await listServersRoute(request("/api/servers"));
    const body = (await response.json()) as ServersBody;

    expect(response.status).toBe(200);
    expect(body.servers).toHaveLength(1);
    expect(body.servers[0]).toMatchObject({ name: "existing", tags: ["prod", "eu"] });
  });

  it("returns 404 for a missing server", async () => {
    const id = nanoid();
    const getResponse = await getServerRoute(request(`/api/servers/${id}`), routeContext(id));
    expect(getResponse.status).toBe(404);

    const patchResponse = await patchServerRoute(
      request(`/api/servers/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "renamed" }),
      }),
      routeContext(id),
    );
    expect(patchResponse.status).toBe(404);

    const confirmResponse = await confirmServerRoute(
      jsonRequest(`/api/servers/${id}/confirm`, {
        hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
      }),
      routeContext(id),
    );
    expect(confirmResponse.status).toBe(404);
  });

  it("updates non-identity fields without resetting the fingerprint", async () => {
    const server = insertServer({ hostKeyFingerprint: `SHA256:${"b".repeat(43)}` });

    const response = await patchServerRoute(
      request(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "renamed", tags: ["eu"] }),
      }),
      routeContext(server.id),
    );
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({
      name: "renamed",
      tags: ["eu"],
      hostKeyFingerprint: `SHA256:${"b".repeat(43)}`,
    });
  });

  it("resets the stored fingerprint and stale error when host or port changes", async () => {
    const server = insertServer({ hostKeyFingerprint: `SHA256:${"b".repeat(43)}` });
    updateServerStatus(db, server.id, {
      status: "offline",
      lastError: "SSH host key does not match the confirmed fingerprint",
    });

    const response = await patchServerRoute(
      request(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ port: 2222 }),
      }),
      routeContext(server.id),
    );
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({ port: 2222, hostKeyFingerprint: null });
    expect(getServer(db, server.id)).toMatchObject({
      hostKeyFingerprint: null,
      status: "unknown",
      lastError: null,
    });
  });
});

describe("server confirm API", () => {
  it("probes an existing server without persisting or authenticating", async () => {
    const server = await startServer();
    const existing = insertServer({
      port: server.port,
      hostKeyFingerprint: server.fingerprint,
    });

    const response = await probeServerRoute(
      request(`/api/servers/${existing.id}/probe`, { method: "POST" }),
      routeContext(existing.id),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      fingerprint: server.fingerprint,
      currentFingerprint: server.fingerprint,
    });
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
    expect(getServer(db, existing.id)?.hostKeyFingerprint).toBe(server.fingerprint);
  });

  it("keeps an identity patch unconfirmed when the following confirm fails", async () => {
    const server = await startServer();
    const oldFingerprint = server.fingerprint;
    const existing = insertServer({
      host: "127.0.0.1",
      port: server.port,
      hostKeyFingerprint: oldFingerprint,
    });

    const patchResponse = await patchServerRoute(
      request(`/api/servers/${existing.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host: "localhost" }),
      }),
      routeContext(existing.id),
    );
    const patched = (await patchResponse.json()) as ServerBody;

    expect(patchResponse.status).toBe(200);
    expect(patched.server).toMatchObject({ host: "localhost", hostKeyFingerprint: null });

    await server.rotateHostKey();

    const confirmResponse = await confirmServerRoute(
      jsonRequest(`/api/servers/${existing.id}/confirm`, {
        hostKeyFingerprint: oldFingerprint,
      }),
      routeContext(existing.id),
    );

    expect(confirmResponse.status).toBe(409);
    expect(await confirmResponse.json()).toMatchObject({ error: { code: "HOST_KEY_MISMATCH" } });
    expect(getServer(db, existing.id)).toMatchObject({
      host: "localhost",
      port: server.port,
      hostKeyFingerprint: null,
    });
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("rotates the fingerprint only after a successful authenticated connect", async () => {
    const server = await startServer();
    const existing = insertServer({
      port: server.port,
      hostKeyFingerprint: server.fingerprint,
    });

    await server.rotateHostKey();
    const newFingerprint = server.fingerprint;
    expect(newFingerprint).not.toBe(existing.hostKeyFingerprint);

    const probe = await probeServerRoute(
      request(`/api/servers/${existing.id}/probe`, { method: "POST" }),
      routeContext(existing.id),
    );
    expect(probe.status).toBe(200);
    expect(await probe.json()).toEqual({
      fingerprint: newFingerprint,
      currentFingerprint: existing.hostKeyFingerprint,
    });
    expect(getServer(db, existing.id)?.hostKeyFingerprint).toBe(existing.hostKeyFingerprint);

    const confirm = await confirmServerRoute(
      jsonRequest(`/api/servers/${existing.id}/confirm`, {
        hostKeyFingerprint: newFingerprint,
      }),
      routeContext(existing.id),
    );
    const body = (await confirm.json()) as ServerBody;

    expect(confirm.status).toBe(200);
    expect(body.server.hostKeyFingerprint).toBe(newFingerprint);
    expect(getServer(db, existing.id)?.hostKeyFingerprint).toBe(newFingerprint);
    expect(server.authAttempts).toBeGreaterThan(0);
  });

  it("blocks a stale fingerprint after rotation without changing the stored value or running commands", async () => {
    const server = await startServer();
    const existing = insertServer({
      port: server.port,
      hostKeyFingerprint: server.fingerprint,
    });

    const probe = await probeServerRoute(
      request(`/api/servers/${existing.id}/probe`, { method: "POST" }),
      routeContext(existing.id),
    );
    const probed = (await probe.json()) as { fingerprint: string };
    await server.rotateHostKey();

    const confirm = await confirmServerRoute(
      jsonRequest(`/api/servers/${existing.id}/confirm`, {
        hostKeyFingerprint: probed.fingerprint,
      }),
      routeContext(existing.id),
    );

    expect(confirm.status).toBe(409);
    expect(await confirm.json()).toMatchObject({ error: { code: "HOST_KEY_MISMATCH" } });
    expect(getServer(db, existing.id)?.hostKeyFingerprint).toBe(existing.hostKeyFingerprint);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });
});

describe("server delete API", () => {
  it("deletes the server and cascades dependent rows", async () => {
    const server = insertServer();
    const now = Date.now();
    const serviceId = nanoid();
    const jobId = nanoid();

    db.insert(services)
      .values({
        id: serviceId,
        serverId: server.id,
        type: "compose",
        name: "app",
        identifier: "app",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(jobs)
      .values({
        id: jobId,
        kind: "check",
        serverId: server.id,
        serviceId,
        status: "queued",
        createdAt: now,
      })
      .run();
    db.insert(jobLogs)
      .values({ jobId, seq: 1, stream: "system", chunk: "started", createdAt: now })
      .run();
    db.insert(packageUpdates)
      .values({
        serverId: server.id,
        package: "openssl",
        currentVersion: "1.0",
        newVersion: "1.1",
        checkedAt: now,
      })
      .run();

    const response = await deleteServerRoute(
      request(`/api/servers/${server.id}`, { method: "DELETE" }),
      routeContext(server.id),
    );

    expect(response.status).toBe(200);
    expect(getServer(db, server.id)).toBeUndefined();
    expect(db.select().from(services).all()).toEqual([]);
    expect(db.select().from(jobs).all()).toEqual([]);
    expect(db.select().from(jobLogs).all()).toEqual([]);
    expect(db.select().from(packageUpdates).all()).toEqual([]);

    const missing = await deleteServerRoute(
      request(`/api/servers/${server.id}`, { method: "DELETE" }),
      routeContext(server.id),
    );
    expect(missing.status).toBe(404);
  });
});

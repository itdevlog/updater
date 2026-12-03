import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { nanoid } from "nanoid";
import { utils } from "ssh2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as deleteKeyRoute } from "@/app/api/keys/[name]/route";
import { GET as listServersRoute, POST as createServerRoute } from "@/app/api/servers/route";
import { GET as getServerRoute, PATCH as patchServerRoute } from "@/app/api/servers/[id]/route";
import { POST as confirmServerRoute } from "@/app/api/servers/[id]/confirm/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import { servers } from "@/lib/db/schema";
import { decryptPassword, encryptPassword } from "@/lib/ssh/password-crypto";
import { startMockSshServer, type MockSshServer } from "../../helpers/ssh-server";

const SECRET = "s".repeat(32);
const ENCRYPTION_SECRET = "k".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";
const PASSWORD = "  initial p@ss: 你好  ";

let dataDir: string;
let keysDir: string;
let db: Database;
let token: string;
let ssh: MockSshServer | undefined;

interface ServerBody {
  server: {
    id: string;
    authMethod: "key" | "password";
    hasPassword: boolean;
    keyFile: string | null;
    hostKeyFingerprint: string | null;
    status: string;
  };
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-password-api-"));
  keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

  const privateKey = utils.generateKeyPairSync("ed25519").private;
  fs.writeFileSync(path.join(keysDir, "id_ed25519"), privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(keysDir, "id_ed25519_2"), privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(keysDir, "invalid-key"), "not an SSH key", { mode: 0o600 });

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
  mutationRateLimiter.reset("admin:local");
});

afterEach(async () => {
  await ssh?.close();
  ssh = undefined;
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

function jsonRequest(
  pathname: string,
  body: unknown,
  method: "POST" | "PATCH" = "POST",
): NextRequest {
  return request(pathname, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

function keyRouteContext(name: string) {
  return { params: Promise.resolve({ name }) };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const startedAt = Date.now();

  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function startPasswordServer(passwordAuth = PASSWORD): Promise<MockSshServer> {
  ssh = await startMockSshServer({
    passwordAuth: { username: "root", password: passwordAuth },
    handler: (command) =>
      command.includes("id -u") ? { stdout: "0\n", code: 0 } : { stdout: "", code: 0 },
  });

  return ssh;
}

function insertPasswordServer(password = PASSWORD, overrides: Record<string, unknown> = {}) {
  const id = nanoid();

  return createServer(db, {
    id,
    name: "password-server",
    host: "127.0.0.1",
    port: ssh?.port ?? 22,
    username: "root",
    authMethod: "password",
    keyFile: null,
    passwordEncrypted: encryptPassword(id, password, ENCRYPTION_SECRET),
    hostKeyFingerprint: ssh?.fingerprint ?? `SHA256:${"a".repeat(43)}`,
    ...overrides,
  });
}

function insertKeyServer(overrides: Record<string, unknown> = {}) {
  return createServer(db, {
    name: "key-server",
    host: "127.0.0.1",
    port: ssh?.port ?? 22,
    username: "root",
    keyFile: "id_ed25519",
    hostKeyFingerprint: ssh?.fingerprint ?? `SHA256:${"b".repeat(43)}`,
    ...overrides,
  });
}

function createPasswordBody(overrides: Record<string, unknown> = {}) {
  return {
    name: "created-password",
    host: "127.0.0.1",
    port: ssh?.port ?? 22,
    username: "root",
    authMethod: "password",
    password: PASSWORD,
    tags: [],
    hostKeyFingerprint: ssh?.fingerprint,
    ...overrides,
  };
}

describe("password server create API", () => {
  it("authenticates with the password before inserting and never exposes the secret", async () => {
    const server = await startPasswordServer();
    const response = await createServerRoute(jsonRequest("/api/servers", createPasswordBody()));
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({
      authMethod: "password",
      hasPassword: true,
      keyFile: null,
      hostKeyFingerprint: server.fingerprint,
    });
    expect(body.server).not.toHaveProperty("password");
    expect(body.server).not.toHaveProperty("passwordEncrypted");
    expect(JSON.stringify(body)).not.toContain(PASSWORD);

    const stored = getServer(db, body.server.id);
    expect(stored?.keyFile).toBeNull();
    expect(stored?.authMethod).toBe("password");
    expect(stored?.passwordEncrypted).not.toBe(PASSWORD);
    expect(stored?.passwordEncrypted).not.toContain(PASSWORD);
    expect(
      decryptPassword(body.server.id, stored?.passwordEncrypted ?? "", ENCRYPTION_SECRET),
    ).toBe(PASSWORD);
    expect(server.passwordAttempts).toBeGreaterThan(0);
    expect(server.commands.some((command) => command.includes("id -u"))).toBe(true);
  });

  it("rejects a wrong password before persistence and without running commands", async () => {
    const server = await startPasswordServer("right-password");
    const response = await createServerRoute(
      jsonRequest("/api/servers", createPasswordBody({ password: "wrong-password" })),
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: "SSH_AUTH_FAILED" } });
    expect(db.select().from(servers).all()).toEqual([]);
    expect(server.passwordAttempts).toBeGreaterThan(0);
    expect(server.commands).toEqual([]);
  });

  it("rejects a host-key mismatch before password authentication", async () => {
    const server = await startPasswordServer();
    const fingerprint = server.fingerprint;
    await server.rotateHostKey();

    const response = await createServerRoute(
      jsonRequest("/api/servers", createPasswordBody({ hostKeyFingerprint: fingerprint })),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "HOST_KEY_MISMATCH" } });
    expect(db.select().from(servers).all()).toEqual([]);
    expect(server.authAttempts).toBe(0);
    expect(server.passwordAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("rejects invalid auth combinations before SSH and DB writes", async () => {
    const server = await startPasswordServer();

    for (const body of [
      createPasswordBody({ password: "" }),
      createPasswordBody({ keyFile: "id_ed25519" }),
      createPasswordBody({ authMethod: "key", keyFile: undefined, password: PASSWORD }),
      createPasswordBody({ password: "a".repeat(1025) }),
      createPasswordBody({ password: "nul\0inside" }),
    ]) {
      const response = await createServerRoute(jsonRequest("/api/servers", body));
      expect(response.status).toBe(400);
    }

    expect(db.select().from(servers).all()).toEqual([]);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("maps a duplicate password server create to VALIDATION_ERROR", async () => {
    const server = await startPasswordServer();

    const first = await createServerRoute(
      jsonRequest("/api/servers", createPasswordBody({ name: "duplicate-one" })),
    );
    expect(first.status).toBe(200);

    const second = await createServerRoute(
      jsonRequest("/api/servers", createPasswordBody({ name: "duplicate-two" })),
    );

    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    expect(db.select().from(servers).all()).toHaveLength(1);
    expect(server.passwordAttempts).toBeGreaterThan(0);
  });

  it("lists servers with safe auth metadata and no encrypted password", async () => {
    await startPasswordServer();
    const row = insertPasswordServer();

    const response = await listServersRoute(request("/api/servers"));
    const body = (await response.json()) as { servers: ServerBody["server"][] };

    expect(response.status).toBe(200);
    expect(body.servers).toEqual([
      expect.objectContaining({
        id: row.id,
        authMethod: "password",
        hasPassword: true,
        keyFile: null,
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("passwordEncrypted");
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  });

  it("returns safe auth metadata on a detail request", async () => {
    await startPasswordServer();
    const row = insertPasswordServer();

    const response = await getServerRoute(request(`/api/servers/${row.id}`), routeContext(row.id));
    const body = (await response.json()) as ServerBody;

    expect(body.server).toMatchObject({ authMethod: "password", hasPassword: true });
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  });
});

describe("password server edit API", () => {
  it("verifies and stores a replacement password", async () => {
    const server = await startPasswordServer("new-password");
    const row = insertPasswordServer("old-password");
    const oldCiphertext = row.passwordEncrypted;

    const response = await patchServerRoute(
      jsonRequest(
        `/api/servers/${row.id}`,
        { authMethod: "password", password: "new-password" },
        "PATCH",
      ),
      routeContext(row.id),
    );
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({ authMethod: "password", hasPassword: true, keyFile: null });
    expect(JSON.stringify(body)).not.toContain("new-password");

    const stored = getServer(db, row.id);
    expect(stored?.passwordEncrypted).not.toBe(oldCiphertext);
    expect(decryptPassword(row.id, stored?.passwordEncrypted ?? "", ENCRYPTION_SECRET)).toBe(
      "new-password",
    );
    expect(server.passwordAttempts).toBeGreaterThan(0);
  });

  it("keeps the stored password when the edit password is blank", async () => {
    await startPasswordServer("current-password");
    const row = insertPasswordServer("current-password");
    const oldCiphertext = row.passwordEncrypted;

    const response = await patchServerRoute(
      jsonRequest(`/api/servers/${row.id}`, { authMethod: "password", password: "" }, "PATCH"),
      routeContext(row.id),
    );

    expect(response.status).toBe(200);
    expect(getServer(db, row.id)?.passwordEncrypted).toBe(oldCiphertext);
  });

  it("switches to key auth, verifies the key and clears the password", async () => {
    await startPasswordServer();
    const row = insertPasswordServer();

    const response = await patchServerRoute(
      jsonRequest(`/api/servers/${row.id}`, { authMethod: "key", keyFile: "id_ed25519" }, "PATCH"),
      routeContext(row.id),
    );
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({
      authMethod: "key",
      hasPassword: false,
      keyFile: "id_ed25519",
    });
    expect(getServer(db, row.id)).toMatchObject({
      authMethod: "key",
      keyFile: "id_ed25519",
      passwordEncrypted: null,
    });
  });

  it("switches to password auth, verifies it and clears the key file", async () => {
    await startPasswordServer("switch-password");
    const row = insertKeyServer();

    const response = await patchServerRoute(
      jsonRequest(
        `/api/servers/${row.id}`,
        { authMethod: "password", password: "switch-password" },
        "PATCH",
      ),
      routeContext(row.id),
    );
    const body = (await response.json()) as ServerBody;

    expect(response.status).toBe(200);
    expect(body.server).toMatchObject({ authMethod: "password", hasPassword: true, keyFile: null });
    const stored = getServer(db, row.id);
    expect(stored).toMatchObject({ authMethod: "password", keyFile: null });
    expect(decryptPassword(row.id, stored?.passwordEncrypted ?? "", ENCRYPTION_SECRET)).toBe(
      "switch-password",
    );
  });

  it("changes nothing when the new password fails authentication", async () => {
    const server = await startPasswordServer("actual-password");
    const row = insertPasswordServer("actual-password");
    const before = getServer(db, row.id);

    const response = await patchServerRoute(
      jsonRequest(
        `/api/servers/${row.id}`,
        { authMethod: "password", password: "wrong-password" },
        "PATCH",
      ),
      routeContext(row.id),
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: "SSH_AUTH_FAILED" } });
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.commands).toEqual([]);
  });

  it("rejects a combined host/port and password change without persisting either", async () => {
    const server = await startPasswordServer("next-password");
    const row = insertPasswordServer("current-password");
    const before = getServer(db, row.id);
    const nextPort = server.port === 2222 ? 2223 : 2222;

    const response = await patchServerRoute(
      jsonRequest(
        `/api/servers/${row.id}`,
        { port: nextPort, authMethod: "password", password: "next-password" },
        "PATCH",
      ),
      routeContext(row.id),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR", message: expect.stringMatching(/separate/i) },
    });
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("rejects a combined host/port and key-file change without persisting either", async () => {
    const server = await startPasswordServer();
    const row = insertKeyServer();
    const before = getServer(db, row.id);
    const nextPort = server.port === 2222 ? 2223 : 2222;

    const response = await patchServerRoute(
      jsonRequest(`/api/servers/${row.id}`, { port: nextPort, keyFile: "id_ed25519_2" }, "PATCH"),
      routeContext(row.id),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR", message: expect.stringMatching(/separate/i) },
    });
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("keeps the prior key file and fingerprint when a key change fails", async () => {
    const server = await startPasswordServer();
    const row = insertKeyServer();
    const before = getServer(db, row.id);

    const response = await patchServerRoute(
      jsonRequest(`/api/servers/${row.id}`, { keyFile: "invalid-key" }, "PATCH"),
      routeContext(row.id),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "KEY_DECRYPT_FAILED" } });
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.commands).toEqual([]);
  });

  it("holds the key lock across key verification and persistence", async () => {
    ssh = await startMockSshServer({
      authDelayMs: 200,
      handler: (command) =>
        command.includes("id -u") ? { stdout: "0\n", code: 0 } : { stdout: "", code: 0 },
    });
    const server = ssh;
    fs.writeFileSync(
      path.join(keysDir, "race-key"),
      fs.readFileSync(path.join(keysDir, "id_ed25519")),
      {
        mode: 0o600,
      },
    );
    const row = insertKeyServer({ hostKeyFingerprint: server.fingerprint });

    const patchPromise = patchServerRoute(
      jsonRequest(`/api/servers/${row.id}`, { keyFile: "race-key" }, "PATCH"),
      routeContext(row.id),
    );

    await waitFor(() => server.authAttempts > 0);
    const deletePromise = deleteKeyRoute(
      request("/api/keys/race-key", { method: "DELETE" }),
      keyRouteContext("race-key"),
    );

    const [patchResponse, deleteResponse] = await Promise.all([patchPromise, deletePromise]);

    expect(patchResponse.status).toBe(200);
    expect(deleteResponse.status).toBe(409);
    expect(await deleteResponse.json()).toMatchObject({ error: { code: "KEY_IN_USE" } });
    expect(fs.existsSync(path.join(keysDir, "race-key"))).toBe(true);
    expect(getServer(db, row.id)?.keyFile).toBe("race-key");
  });

  it("changes nothing when the host key changed before a credential edit", async () => {
    const server = await startPasswordServer("next-password");
    const row = insertPasswordServer("current-password");
    const before = getServer(db, row.id);
    await server.rotateHostKey();

    const response = await patchServerRoute(
      jsonRequest(
        `/api/servers/${row.id}`,
        { authMethod: "password", password: "next-password" },
        "PATCH",
      ),
      routeContext(row.id),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "HOST_KEY_MISMATCH" } });
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("rejects conflicting credential fields without persisting or authenticating", async () => {
    const server = await startPasswordServer("new-password");
    const row = insertPasswordServer("old-password");
    const before = getServer(db, row.id);

    const response = await patchServerRoute(
      jsonRequest(
        `/api/servers/${row.id}`,
        { authMethod: "password", password: "new-password", keyFile: "id_ed25519" },
        "PATCH",
      ),
      routeContext(row.id),
    );

    expect(response.status).toBe(400);
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.authAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });

  it("resets the confirmed fingerprint on an identity change but retains stored credentials", async () => {
    await startPasswordServer();
    const row = insertPasswordServer();
    const ciphertext = row.passwordEncrypted;

    const response = await patchServerRoute(
      jsonRequest(`/api/servers/${row.id}`, { port: 2222 }, "PATCH"),
      routeContext(row.id),
    );

    expect(response.status).toBe(200);
    expect(getServer(db, row.id)).toMatchObject({
      port: 2222,
      hostKeyFingerprint: null,
      authMethod: "password",
      keyFile: null,
      passwordEncrypted: ciphertext,
    });
  });
});

describe("password server confirm API", () => {
  it("authenticates with the decrypted password after the host key matches", async () => {
    const server = await startPasswordServer();
    const row = insertPasswordServer();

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
      authMethod: "password",
    });
    expect(server.passwordAttempts).toBeGreaterThan(0);
  });

  it("persists no credential when confirm authentication fails", async () => {
    const server = await startPasswordServer("different-password");
    const row = insertPasswordServer("wrong-stored-password");
    const before = getServer(db, row.id);

    const response = await confirmServerRoute(
      jsonRequest(`/api/servers/${row.id}/confirm`, {
        hostKeyFingerprint: server.fingerprint,
      }),
      routeContext(row.id),
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: "SSH_AUTH_FAILED" } });
    expect(getServer(db, row.id)).toEqual(before);
    expect(server.passwordAttempts).toBeGreaterThan(0);
    expect(server.commands).toEqual([]);
  });

  it("blocks host-key mismatch before password authentication", async () => {
    const server = await startPasswordServer();
    const row = insertPasswordServer();
    await server.rotateHostKey();

    const response = await confirmServerRoute(
      jsonRequest(`/api/servers/${row.id}/confirm`, {
        hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
      }),
      routeContext(row.id),
    );

    expect(response.status).toBe(409);
    expect(server.authAttempts).toBe(0);
    expect(server.passwordAttempts).toBe(0);
    expect(server.commands).toEqual([]);
  });
});

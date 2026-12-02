import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { utils } from "ssh2";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as deleteKeyRoute } from "@/app/api/keys/[name]/route";
import { GET as getKeysRoute, POST as postKeysRoute } from "@/app/api/keys/route";
import { POST as createServerRoute } from "@/app/api/servers/route";
import { POST as probeServerRoute } from "@/app/api/servers/probe/route";
import { mutationRateLimiter, probeRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import { createSshKey, listSshKeys } from "@/lib/db/repositories/ssh-keys";
import { createServer } from "@/lib/db/repositories/servers";
import { sshKeys } from "@/lib/db/schema";
import { servers } from "@/lib/db/schema";
import { MAX_KEY_REQUEST_BYTES, MAX_PRIVATE_KEY_BYTES } from "@/lib/keys/limits";
import { startMockSshServer } from "../../helpers/ssh-server";

const SECRET = "s".repeat(32);
const ENCRYPTION_SECRET = "k".repeat(32);
const PASSPHRASE = "correct horse battery staple";
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

let dataDir: string;
let keysDir: string;
let db: Database;
let token: string;
let plainKey: string;
let encryptedKey: string;
let publicKey: string;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-keys-api-"));
  keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });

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

  plainKey = utils.generateKeyPairSync("ed25519").private;
  publicKey = utils.generateKeyPairSync("ed25519").public;
  encryptedKey = utils.generateKeyPairSync("ed25519", {
    passphrase: PASSPHRASE,
    cipher: "aes256-ctr",
    rounds: 16,
  }).private;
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
  db.delete(sshKeys).run();
  fs.rmSync(keysDir, { recursive: true, force: true });
  fs.mkdirSync(keysDir, { mode: 0o700 });
  mutationRateLimiter.reset("admin:local");
  probeRateLimiter.reset("local");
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

function uploadRequest(body: unknown, authenticated = true, origin = BASE_URL): NextRequest {
  return request(
    "/api/keys",
    {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
    },
    authenticated,
  );
}

function rawUploadRequest(body: string): NextRequest {
  return request("/api/keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();

  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function probeFingerprint(port: number): Promise<string> {
  const response = await probeServerRoute(
    request("/api/servers/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "127.0.0.1", port, username: "root" }),
    }),
  );

  expect(response.status).toBe(200);
  return ((await response.json()) as { fingerprint: string }).fingerprint;
}

function padKey(key: string, bytes: number): string {
  return key + " ".repeat(bytes - Buffer.byteLength(key));
}

function deleteRequest(name: string, authenticated = true): NextRequest {
  return request(`/api/keys/${encodeURIComponent(name)}`, { method: "DELETE" }, authenticated);
}

async function upload(name: string, privateKey: string, passphrase?: string) {
  return postKeysRoute(
    uploadRequest({ name, privateKey, ...(passphrase === undefined ? {} : { passphrase }) }),
  );
}

describe("keys API", () => {
  it("requires a session and same-origin mutation", async () => {
    expect((await getKeysRoute(request("/api/keys", {}, false))).status).toBe(401);
    expect(
      (await postKeysRoute(uploadRequest({ name: "x", privateKey: plainKey }, false))).status,
    ).toBe(401);

    const crossOrigin = await postKeysRoute(
      uploadRequest({ name: "x", privateKey: plainKey }, true, "https://evil.example"),
    );
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
    expect(listSshKeys(db)).toEqual([]);
  });

  it("requires a session and same-origin for DELETE", async () => {
    expect(
      (
        await deleteKeyRoute(deleteRequest("x", false), {
          params: Promise.resolve({ name: "x" }),
        })
      ).status,
    ).toBe(401);

    const crossOrigin = await deleteKeyRoute(
      request("/api/keys/x", {
        method: "DELETE",
        headers: { origin: "https://evil.example" },
      }),
      { params: Promise.resolve({ name: "x" }) },
    );
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
  });

  it("uploads a plain key, returns safe metadata and lists it without content", async () => {
    const response = await upload("id_ed25519", plainKey);
    const raw = await response.text();

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(raw).not.toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(raw).not.toContain(plainKey);
    expect(JSON.parse(raw)).toMatchObject({
      key: {
        name: "id_ed25519",
        keyType: "ed25519",
        hasPassphrase: false,
      },
    });
    expect(fs.statSync(path.join(keysDir, "id_ed25519")).mode & 0o777).toBe(0o600);

    const list = await getKeysRoute(request("/api/keys"));
    const listRaw = await list.text();
    expect(list.status).toBe(200);
    expect(listRaw).not.toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(JSON.parse(listRaw)).toMatchObject({
      keys: [expect.objectContaining({ name: "id_ed25519", hasPassphrase: false })],
    });
  });

  it("stores an encrypted key's passphrase only as ciphertext", async () => {
    const response = await upload("encrypted", encryptedKey, PASSPHRASE);
    const raw = await response.text();

    expect(response.status).toBe(201);
    expect(raw).not.toContain(PASSPHRASE);
    expect(JSON.parse(raw)).toMatchObject({ key: { hasPassphrase: true } });
    expect(listSshKeys(db)[0]?.passphraseEncrypted).toMatch(/^v1:/);
    expect(listSshKeys(db)[0]?.passphraseEncrypted).not.toContain(PASSPHRASE);
  });

  it("returns KEY_EXISTS for an existing file and preserves it", async () => {
    expect((await upload("duplicate", plainKey)).status).toBe(201);
    const original = fs.readFileSync(path.join(keysDir, "duplicate"), "utf8");

    const duplicate = await upload("duplicate", plainKey);
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: { code: "KEY_EXISTS" } });
    expect(fs.readFileSync(path.join(keysDir, "duplicate"), "utf8")).toBe(original);
  });

  it("rejects invalid key/passphrase combinations and public keys", async () => {
    const invalidBodies = [
      { name: "public", privateKey: publicKey },
      { name: "garbage", privateKey: "not a key" },
      { name: "encrypted", privateKey: encryptedKey },
      { name: "plain", privateKey: plainKey, passphrase: "unexpected" },
      { name: "encrypted-wrong", privateKey: encryptedKey, passphrase: "wrong" },
    ];

    for (const body of invalidBodies) {
      const response = await upload(body.name, body.privateKey, body.passphrase);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "KEY_INVALID" } });
      expect(fs.existsSync(path.join(keysDir, body.name))).toBe(false);
    }
  });

  it("rejects a request body above the 128 KiB boundary before JSON parsing", async () => {
    const response = await postKeysRoute(rawUploadRequest("x".repeat(MAX_KEY_REQUEST_BYTES + 1)));
    const body = (await response.json()) as { error: { code: string; message: string } };

    expect(response.status).toBe(400);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.message).toBe("Request body is too large");
    expect(fs.readdirSync(keysDir)).toEqual([]);
  });

  it("enforces the 64 KiB key boundary at the exact byte limit through the route", async () => {
    const exact = padKey(plainKey, MAX_PRIVATE_KEY_BYTES);
    const accepted = await upload("exact-limit", exact);
    expect(accepted.status).toBe(201);

    const rejected = await upload("over-limit", `${exact} `);
    const body = (await rejected.json()) as { error: { code: string; message: string } };

    expect(rejected.status).toBe(400);
    expect(body.error.code).toBe("KEY_INVALID");
    expect(body.error.message).toContain("64 KiB");
    expect(fs.existsSync(path.join(keysDir, "over-limit"))).toBe(false);
  });

  it("recovers an orphan metadata row by re-uploading the missing file", async () => {
    createSshKey(db, { name: "orphan-recover", keyType: null, passphraseEncrypted: null });

    const response = await upload("orphan-recover", plainKey);

    expect(response.status).toBe(201);
    expect(listSshKeys(db).find((row) => row.name === "orphan-recover")).toMatchObject({
      keyType: "ed25519",
    });
    expect(fs.existsSync(path.join(keysDir, "orphan-recover"))).toBe(true);
  });

  it("hides orphan metadata and shows manual files", async () => {
    createSshKey(db, { name: "orphan-row", keyType: null, passphraseEncrypted: null });
    fs.writeFileSync(path.join(keysDir, "manual"), plainKey, { mode: 0o600 });
    fs.chmodSync(path.join(keysDir, "manual"), 0o600);

    const response = await getKeysRoute(request("/api/keys"));
    const body = (await response.json()) as {
      keys: Array<{ name: string; hasPassphrase: boolean }>;
    };

    expect(body.keys).toEqual([expect.objectContaining({ name: "manual", hasPassphrase: false })]);
  });

  it("refuses to delete an in-use key and deletes an unused key", async () => {
    expect((await upload("in-use", plainKey)).status).toBe(201);
    createServer(db, {
      name: "web",
      host: "192.0.2.10",
      username: "root",
      keyFile: "in-use",
      hostKeyFingerprint: "SHA256:" + "a".repeat(43),
    });

    const inUse = await deleteKeyRoute(deleteRequest("in-use"), {
      params: Promise.resolve({ name: "in-use" }),
    });
    expect(inUse.status).toBe(409);
    expect(await inUse.json()).toMatchObject({ error: { code: "KEY_IN_USE" } });
    expect(fs.existsSync(path.join(keysDir, "in-use"))).toBe(true);
    expect(listSshKeys(db).map((row) => row.name)).toContain("in-use");

    db.delete(servers).run();
    const deleted = await deleteKeyRoute(deleteRequest("in-use"), {
      params: Promise.resolve({ name: "in-use" }),
    });
    expect(deleted.status).toBe(200);
    expect(fs.existsSync(path.join(keysDir, "in-use"))).toBe(false);
    expect(listSshKeys(db)).toEqual([]);
  });

  it("deletes an orphan metadata row whose file is already missing", async () => {
    createSshKey(db, { name: "missing-file", keyType: null, passphraseEncrypted: null });

    const response = await deleteKeyRoute(deleteRequest("missing-file"), {
      params: Promise.resolve({ name: "missing-file" }),
    });

    expect(response.status).toBe(200);
    expect(listSshKeys(db)).toEqual([]);
  });

  it("serializes DELETE with an in-flight authenticated server create", async () => {
    const ssh = await startMockSshServer({
      authDelayMs: 150,
      handler: (command) =>
        command.includes("id -u") ? { stdout: "0\n", code: 0 } : { stdout: "", code: 0 },
    });

    try {
      expect((await upload("locked", plainKey)).status).toBe(201);
      const fingerprint = await probeFingerprint(ssh.port);
      const create = createServerRoute(
        request("/api/servers", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "locked-server",
            host: "127.0.0.1",
            port: ssh.port,
            username: "root",
            keyFile: "locked",
            hostKeyFingerprint: fingerprint,
          }),
        }),
      );

      await waitFor(() => ssh.authAttempts > 0);
      const deletion = deleteKeyRoute(deleteRequest("locked"), {
        params: Promise.resolve({ name: "locked" }),
      });
      const [created, deleted] = await Promise.all([create, deletion]);

      expect(created.status).toBe(200);
      expect(deleted.status).toBe(409);
      expect(await deleted.json()).toMatchObject({ error: { code: "KEY_IN_USE" } });
      expect(fs.existsSync(path.join(keysDir, "locked"))).toBe(true);
      expect(listSshKeys(db).map((row) => row.name)).toContain("locked");
    } finally {
      await ssh.close();
    }
  });
});

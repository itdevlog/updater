import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { nanoid } from "nanoid";
import { utils } from "ssh2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as confirmServerRoute } from "@/app/api/servers/[id]/confirm/route";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db";
import {
  createServer,
  getServer,
  setServerFingerprint,
  updateServerStatus,
} from "@/lib/db/repositories/servers";
import { jobs, servers } from "@/lib/db/schema";
import { getServerDetail } from "@/lib/views/server-detail";
import { startMockSshServer, type MockSshServer } from "../../helpers/ssh-server";

const SECRET = "s".repeat(32);
const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");
const BASE_URL = "http://updater.local";

let dataDir: string;
let keysDir: string;
let db: Database;
let token: string;
let ssh: MockSshServer | undefined;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-confirm-mismatch-"));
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
  db.delete(jobs).run();
  db.delete(servers).run();
  mutationRateLimiter.reset("admin:local");
});

afterEach(async () => {
  if (ssh !== undefined) {
    await ssh.close();
    ssh = undefined;
  }
});

describe("host key mismatch resolution", () => {
  it("keeps mismatch active before rotation and clears it after a successful confirm", async () => {
    ssh = await startMockSshServer({
      handler: (command) => (command.includes("id -u") ? { stdout: "0\n", code: 0 } : { code: 1 }),
    });
    const existing = createServer(db, {
      name: "rotate-me",
      host: "127.0.0.1",
      port: ssh.port,
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: ssh.fingerprint,
    });

    const mismatchAt = Date.now() - 10_000;
    db.insert(jobs)
      .values({
        id: nanoid(),
        kind: "check",
        serverId: existing.id,
        status: "failed",
        createdAt: mismatchAt,
        finishedAt: mismatchAt + 1,
        errorCode: "HOST_KEY_MISMATCH",
        errorMessage: "SSH host key does not match the confirmed fingerprint",
      })
      .run();

    expect((await getServerDetail(db, existing.id)).hostKey.state).toBe("mismatch");

    await ssh.rotateHostKey();
    const newFingerprint = ssh.fingerprint;
    expect(newFingerprint).not.toBe(existing.hostKeyFingerprint);

    const confirm = await confirmServerRoute(
      jsonRequest(`/api/servers/${existing.id}/confirm`, {
        hostKeyFingerprint: newFingerprint,
      }),
      { params: Promise.resolve({ id: existing.id }) },
    );

    expect(confirm.status).toBe(200);
    expect(ssh.authAttempts).toBeGreaterThan(0);

    const rotated = getServer(db, existing.id);
    expect(rotated?.hostKeyFingerprint).toBe(newFingerprint);
    expect(rotated?.status).toBe("online");
    expect(rotated?.lastSeenAt).not.toBeNull();

    const detail = await getServerDetail(db, existing.id);
    expect(detail.hostKey.state).toBe("confirmed");
    expect(detail.jobsTotal).toBe(1);
  });

  it("clears a historical mismatch when a later successful connection is persisted", async () => {
    const server = createServer(db, {
      name: "already-fixed",
      host: "192.0.2.44",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"c".repeat(43)}`,
    });
    const mismatchAt = Date.now() - 5_000;
    db.insert(jobs)
      .values({
        id: nanoid(),
        kind: "scan",
        serverId: server.id,
        status: "failed",
        createdAt: mismatchAt,
        finishedAt: mismatchAt + 1,
        errorCode: "HOST_KEY_MISMATCH",
      })
      .run();

    expect((await getServerDetail(db, server.id)).hostKey.state).toBe("mismatch");

    setServerFingerprint(db, server.id, `SHA256:${"d".repeat(43)}`);
    updateServerStatus(db, server.id, {
      status: "online",
      lastSeenAt: Date.now(),
      lastError: null,
    });

    expect((await getServerDetail(db, server.id)).hostKey.state).toBe("confirmed");
  });
});

function jsonRequest(pathname: string, body: unknown): NextRequest {
  return new NextRequest(`${BASE_URL}${pathname}`, {
    method: "POST",
    headers: {
      cookie: `${SESSION_COOKIE}=${token}`,
      "content-type": "application/json",
      origin: BASE_URL,
    },
    body: JSON.stringify(body),
  });
}

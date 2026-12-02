import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { utils } from "ssh2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "@/lib/config/env";
import type { Database } from "@/lib/db";
import { createServer } from "@/lib/db/repositories/servers";
import { createDefaultDeps } from "@/lib/runtime";
import { uploadKey } from "@/lib/ssh/key-store";
import { createTestDb } from "../../helpers/db";
import { startMockSshServer, type MockSshServer } from "../../helpers/ssh-server";

const ENCRYPTION_SECRET = "k".repeat(32);
const PASSPHRASE = "worker-passphrase";

let db: Database;
let dataDir: string;
let keysDir: string;
let ssh: MockSshServer | undefined;

beforeEach(() => {
  db = createTestDb();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-runtime-connector-"));
  keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });
});

afterEach(async () => {
  await ssh?.close();
  ssh = undefined;
  db.$client.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("runtime defaultConnector", () => {
  it("uses the stored passphrase for an encrypted key", async () => {
    ssh = await startMockSshServer({
      handler: (command) =>
        command.includes("id -u") ? { stdout: "0\n", code: 0 } : { stdout: "", code: 0 },
    });
    uploadKey(db, keysDir, ENCRYPTION_SECRET, {
      name: "worker-key",
      privateKey: utils.generateKeyPairSync("ed25519", {
        passphrase: PASSPHRASE,
        cipher: "aes256-ctr",
        rounds: 16,
      }).private,
      passphrase: PASSPHRASE,
    });
    const server = createServer(db, {
      name: "worker-server",
      host: "127.0.0.1",
      port: ssh.port,
      username: "root",
      keyFile: "worker-key",
      hostKeyFingerprint: ssh.fingerprint,
    });
    const env = loadEnv({
      ADMIN_PASSWORD: "admin-password-123",
      SESSION_SECRET: "s".repeat(32),
      KEY_ENCRYPTION_SECRET: ENCRYPTION_SECRET,
      DATABASE_PATH: path.join(dataDir, "unused.db"),
      KEYS_DIR: keysDir,
      MIGRATIONS_DIR: path.resolve(process.cwd(), "drizzle"),
    });

    const executor = await createDefaultDeps(db, env).connect(server, new AbortController().signal);

    try {
      expect(executor.isRoot).toBe(true);
      expect(ssh.authAttempts).toBeGreaterThan(0);
      expect(ssh.commands.some((command) => command.includes("id -u"))).toBe(true);
    } finally {
      executor.close();
    }
  });
});

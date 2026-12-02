import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "@/lib/config/env";
import type { Database } from "@/lib/db";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { createServer } from "@/lib/db/repositories/servers";
import { jobs } from "@/lib/db/schema";
import type { ScanResult } from "@/lib/discovery/types";
import { executeJob } from "@/lib/jobs/execute";
import { createDefaultDeps } from "@/lib/runtime";
import { encryptPassword } from "@/lib/ssh/password-crypto";
import { createTestDb } from "../../helpers/db";
import { FakeLogSink } from "../../helpers/fake-log";
import { startMockSshServer, type MockSshServer } from "../../helpers/ssh-server";

const ENCRYPTION_SECRET = "k".repeat(32);
const PASSWORD = "worker password: 你好 ";

let db: Database;
let dataDir: string;
let keysDir: string;
let ssh: MockSshServer | undefined;

beforeEach(() => {
  db = createTestDb();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "updater-password-connector-"));
  keysDir = path.join(dataDir, "keys");
  fs.mkdirSync(keysDir, { mode: 0o700 });
});

afterEach(async () => {
  await ssh?.close();
  ssh = undefined;
  db.$client.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function env() {
  return loadEnv({
    ADMIN_PASSWORD: "admin-password-123",
    SESSION_SECRET: "s".repeat(32),
    KEY_ENCRYPTION_SECRET: ENCRYPTION_SECRET,
    DATABASE_PATH: path.join(dataDir, "unused.db"),
    KEYS_DIR: keysDir,
    MIGRATIONS_DIR: path.resolve(process.cwd(), "drizzle"),
  });
}

function createPasswordServer(passwordEncrypted: string, overrides: Record<string, unknown> = {}) {
  const id = nanoid();

  return createServer(db, {
    id,
    name: "worker-password-server",
    host: "127.0.0.1",
    port: ssh?.port ?? 22,
    username: "root",
    authMethod: "password",
    keyFile: null,
    passwordEncrypted,
    hostKeyFingerprint: ssh?.fingerprint ?? `SHA256:${"a".repeat(43)}`,
    ...overrides,
  });
}

describe("runtime defaultConnector with password auth", () => {
  it("decrypts the stored password immediately before authenticating", async () => {
    ssh = await startMockSshServer({
      passwordAuth: { username: "root", password: PASSWORD },
      handler: (command) =>
        command.includes("id -u") ? { stdout: "0\n", code: 0 } : { stdout: "", code: 0 },
    });
    const id = nanoid();
    const server = createPasswordServer(encryptPassword(id, PASSWORD, ENCRYPTION_SECRET), {
      id,
    });

    const executor = await createDefaultDeps(db, env()).connect(
      server,
      new AbortController().signal,
    );

    try {
      expect(executor.isRoot).toBe(true);
      expect(ssh.passwordAttempts).toBeGreaterThan(0);
      expect(ssh.commands.some((command) => command.includes("id -u"))).toBe(true);
    } finally {
      executor.close();
    }
  });

  it("fails closed before password authentication on a TOFU mismatch", async () => {
    ssh = await startMockSshServer({
      passwordAuth: { username: "root", password: PASSWORD },
      handler: () => ({ stdout: "must not run", code: 0 }),
    });
    const id = nanoid();
    const server = createPasswordServer(encryptPassword(id, PASSWORD, ENCRYPTION_SECRET), {
      id,
      hostKeyFingerprint: "SHA256:wrong",
    });

    await expect(
      createDefaultDeps(db, env()).connect(server, new AbortController().signal),
    ).rejects.toMatchObject({ code: "HOST_KEY_MISMATCH" });

    expect(ssh.authAttempts).toBe(0);
    expect(ssh.passwordAttempts).toBe(0);
    expect(ssh.commands).toEqual([]);
  });

  it("fails closed before authentication when the password cannot be decrypted", async () => {
    ssh = await startMockSshServer({
      passwordAuth: { username: "root", password: PASSWORD },
      handler: () => ({ stdout: "must not run", code: 0 }),
    });
    const server = createPasswordServer("v1:invalid:invalid:invalid");

    await expect(
      createDefaultDeps(db, env()).connect(server, new AbortController().signal),
    ).rejects.toMatchObject({ code: "SSH_PASSWORD_DECRYPT_FAILED" });

    expect(ssh.authAttempts).toBe(0);
    expect(ssh.commands).toEqual([]);
  });

  it("runs a worker scan and server check through the password connector", async () => {
    ssh = await startMockSshServer({
      passwordAuth: { username: "root", password: PASSWORD },
      handler: (command) => {
        if (command.includes("id -u")) {
          return { stdout: "0\n", code: 0 };
        }
        if (command.includes("uname -m")) {
          return { stdout: "x86_64\n", code: 0 };
        }

        return { stdout: "", code: 0 };
      },
    });
    const id = nanoid();
    const server = createPasswordServer(encryptPassword(id, PASSWORD, ENCRYPTION_SECRET), { id });
    const baseDeps = createDefaultDeps(db, env());
    const scanResult: ScanResult = {
      candidates: [],
      coverage: {
        compose: { status: "complete" },
        container: { status: "complete" },
        systemd: { status: "complete" },
        git: { status: "complete" },
      },
      warnings: [],
      environment: {
        osName: "Ubuntu",
        osVersion: "24.04",
        dockerVersion: null,
        composeVersion: null,
        systemdAvailable: true,
        aptAvailable: true,
      },
    };

    const scanJob = enqueueJob(db, { kind: "scan", serverId: server.id }).job;
    const scan = await executeJob(
      { ...baseDeps, scanServer: async () => scanResult },
      scanJob,
      new FakeLogSink(),
    );
    expect(scan?.counts).toBeDefined();
    expect(ssh.passwordAttempts).toBeGreaterThan(0);

    db.delete(jobs).where(eq(jobs.id, scanJob.id)).run();
    const checkJob = enqueueJob(db, { kind: "check", serverId: server.id }).job;
    const check = await executeJob(baseDeps, checkJob, new FakeLogSink());
    expect(check?.counts).toMatchObject({ total: 0, failed: 0 });
    expect(ssh.commands.some((command) => command.includes("uname -m"))).toBe(true);
  });

  it("runs an apt check through the password connector", async () => {
    ssh = await startMockSshServer({
      passwordAuth: { username: "root", password: PASSWORD },
      handler: (command) => {
        if (command.includes("id -u")) {
          return { stdout: "0\n", code: 0 };
        }
        if (command.includes("uname -m")) {
          return { stdout: "x86_64\n", code: 0 };
        }
        if (command.includes("apt-get -s upgrade")) {
          return {
            stdout:
              "Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])\n" +
              "Inst tzdata [2024a] (2024b Debian:12.5/stable [all])\n",
            code: 0,
          };
        }
        if (command.includes("reboot-required")) {
          return { stdout: "", code: 1 };
        }

        return { stdout: "", code: 0 };
      },
    });
    const id = nanoid();
    const server = createPasswordServer(encryptPassword(id, PASSWORD, ENCRYPTION_SECRET), { id });
    const job = enqueueJob(db, { kind: "apt_check", serverId: server.id }).job;

    const result = await executeJob(createDefaultDeps(db, env()), job, new FakeLogSink());

    expect(result).toMatchObject({
      rebootRequired: false,
      counts: { total: 2, security: 1 },
    });
    expect(ssh.passwordAttempts).toBeGreaterThan(0);
    expect(ssh.commands.some((command) => command.includes("apt-get -s upgrade"))).toBe(true);
  });

  it("rejects a wrong stored password without commands", async () => {
    ssh = await startMockSshServer({
      passwordAuth: { username: "root", password: "expected" },
      handler: () => ({ stdout: "must not run", code: 0 }),
    });
    const id = nanoid();
    const server = createPasswordServer(encryptPassword(id, "wrong", ENCRYPTION_SECRET), { id });

    await expect(
      createDefaultDeps(db, env()).connect(server, new AbortController().signal),
    ).rejects.toMatchObject({ code: "SSH_AUTH_FAILED" });

    expect(ssh.passwordAttempts).toBeGreaterThan(0);
    expect(ssh.commands).toEqual([]);
  });
});

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

import {
  E2E_ADMIN_PASSWORD,
  E2E_APP_LOG_PATH,
  E2E_BASE_URL,
  E2E_DATA_DIR,
  E2E_DB_PATH,
  E2E_KEYS_DIR,
  E2E_PORT,
  E2E_ROOT,
  E2E_SESSION_SECRET,
  E2E_SSH_INFO_PATH,
} from "./env";
import { startMockSshServer } from "./mock-ssh";

const STARTUP_TIMEOUT_MS = 90_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function assertPortFree(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () =>
      reject(new Error(`E2E port ${port} is already in use; stop the other process first`)),
    );
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => resolve());
    });
  });
}

async function waitForHealth(child: ChildProcess): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  while (Date.now() < deadline) {
    if (exited) {
      break;
    }
    try {
      const response = await fetch(`${E2E_BASE_URL}/api/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // The server is still booting.
    }
    await delay(250);
  }

  let log = "";
  try {
    log = await readFile(E2E_APP_LOG_PATH, "utf8");
  } catch {
    // No log is available; the generic message below is enough.
  }
  throw new Error(
    `E2E app did not become healthy at ${E2E_BASE_URL}. Last output:\n${log.slice(-4_000)}`,
  );
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  child.kill("SIGTERM");
  const exited = once(child, "exit").then(() => true);
  const timedOut = delay(SHUTDOWN_TIMEOUT_MS).then(() => false);
  const stopped = await Promise.race([exited, timedOut]);

  if (!stopped && child.exitCode === null) {
    child.kill("SIGKILL");
    await once(child, "exit").catch(() => undefined);
  }
}

/**
 * Playwright global setup owns the whole isolated stack: it wipes the temporary
 * data/keys directories, starts the mock SSH server, writes its client key with
 * mode 0600, and only then starts the production Next.js server against a fresh
 * SQLite database. No real server or secret is ever used.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  await rm(E2E_ROOT, { recursive: true, force: true });
  await mkdir(E2E_DATA_DIR, { recursive: true });
  await mkdir(E2E_KEYS_DIR, { recursive: true });

  const ssh = await startMockSshServer();
  const keyPath = path.join(E2E_KEYS_DIR, "e2e_id_ed25519");
  await writeFile(keyPath, ssh.clientKey, { mode: 0o600 });
  await chmod(keyPath, 0o600);
  await writeFile(
    E2E_SSH_INFO_PATH,
    JSON.stringify({ port: ssh.port, fingerprint: ssh.fingerprint }, null, 2),
  );

  await assertPortFree(E2E_PORT);

  const log = createWriteStream(E2E_APP_LOG_PATH, { flags: "a" });
  const child = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(E2E_PORT),
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        ADMIN_PASSWORD: E2E_ADMIN_PASSWORD,
        SESSION_SECRET: E2E_SESSION_SECRET,
        DATABASE_PATH: E2E_DB_PATH,
        KEYS_DIR: E2E_KEYS_DIR,
        MIGRATIONS_DIR: path.join(process.cwd(), "drizzle"),
        TIMEZONE: "UTC",
        TZ: "UTC",
        COOKIE_SECURE: "false",
        PORT: String(E2E_PORT),
        LOG_LEVEL: "warn",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);

  try {
    await waitForHealth(child);
  } catch (error) {
    await stopChild(child);
    log.end();
    await ssh.close();
    throw error;
  }

  return async () => {
    await stopChild(child);
    log.end();
    await ssh.close();
  };
}

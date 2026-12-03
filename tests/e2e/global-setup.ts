import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import ssh2 from "ssh2";

const { utils } = ssh2 as typeof import("ssh2");
import {
  defaultMockHandler,
  rotorMockHandler,
  startMockControlServer,
  startMockSshServer,
  type MockControlServer,
  type MockSshServer,
} from "./mock-ssh";
import { seedDatabase } from "./seed";
import {
  E2E_APP_LOG,
  E2E_BASE_URL,
  E2E_DATABASE_PATH,
  E2E_KEY_FILE,
  E2E_KEYS_DIR,
  E2E_MIGRATIONS_DIR,
  E2E_PORT,
  E2E_SESSION_SECRET,
  E2E_ADMIN_PASSWORD,
  MOCK_CONTROL_PORT,
  MOCK_ROTATING_PORT,
  MOCK_STABLE_PORT,
  RUNTIME_DIR,
  e2eAppEnv,
} from "./runtime";

const OS_RELEASE = 'NAME="Ubuntu"\nVERSION_ID="24.04"\nPRETTY_NAME="Ubuntu 24.04 LTS"\n';

export default async function globalSetup(): Promise<() => Promise<void>> {
  await assertPortFree(E2E_PORT, "Next app");
  await assertPortFree(MOCK_CONTROL_PORT, "mock control");
  await assertPortFree(MOCK_STABLE_PORT, "mock SSH stable");
  await assertPortFree(MOCK_ROTATING_PORT, "mock SSH rotor");

  fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
  fs.mkdirSync(E2E_KEYS_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(RUNTIME_DIR, 0o700);
  fs.chmodSync(E2E_KEYS_DIR, 0o700);

  const privateKey = utils.generateKeyPairSync("ed25519").private;
  const keyPath = path.join(E2E_KEYS_DIR, E2E_KEY_FILE);
  fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);

  let stable: MockSshServer | undefined;
  let rotor: MockSshServer | undefined;
  let control: MockControlServer | undefined;
  let app: ChildProcess | undefined;

  try {
    stable = await startMockSshServer({
      port: MOCK_STABLE_PORT,
      handler: defaultMockHandler,
      passwordAuth: { username: "e2e-pw", password: "e2e-password" },
      files: {
        "/etc/os-release": OS_RELEASE,
        "/srv/live-app/package.json": JSON.stringify({
          name: "live-app",
          scripts: { build: "next build" },
        }),
        "/srv/live-app/package-lock.json": "{}",
        "/srv/badbuild/package.json": JSON.stringify({
          name: "bad-build-app",
          scripts: { build: "next build" },
        }),
        "/srv/badbuild/package-lock.json": "{}",
        "/srv/slow-apply/package.json": JSON.stringify({
          name: "slow-apply-app",
          scripts: { build: "next build" },
        }),
        "/srv/slow-apply/package-lock.json": "{}",
        "/srv/bulk-git/package.json": JSON.stringify({
          name: "bulk-git",
          scripts: { build: "next build" },
        }),
        "/srv/bulk-git/package-lock.json": "{}",
        "/srv/shop/compose.yaml": "services:\n  web:\n    image: nginx:1\n",
      },
    });
    rotor = await startMockSshServer({ port: MOCK_ROTATING_PORT, handler: rotorMockHandler });
    control = await startMockControlServer(
      [
        { name: "stable", server: stable },
        { name: "rotor", server: rotor },
      ],
      MOCK_CONTROL_PORT,
    );

    if (stable.port !== MOCK_STABLE_PORT || rotor.port !== MOCK_ROTATING_PORT) {
      throw new Error(
        `Mock SSH ports changed: stable=${stable.port} rotor=${rotor.port}; expected ${MOCK_STABLE_PORT}/${MOCK_ROTATING_PORT}`,
      );
    }

    fs.mkdirSync(path.dirname(E2E_DATABASE_PATH), { recursive: true });
    seedDatabase(E2E_DATABASE_PATH, E2E_MIGRATIONS_DIR, {
      stable: stable.fingerprint,
      rotating: rotor.fingerprint,
      keyFile: E2E_KEY_FILE,
    });

    app = spawn(
      process.execPath,
      [
        path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next"),
        "start",
        "-p",
        String(E2E_PORT),
      ],
      {
        cwd: process.cwd(),
        env: e2eAppEnv(),
        detached: true,
        stdio: ["ignore", fs.openSync(E2E_APP_LOG, "a"), fs.openSync(E2E_APP_LOG, "a")],
      },
    );

    await waitForHealth(app);
  } catch (error) {
    await stopApp(app);
    await closeQuietly(control);
    await closeQuietly(stable);
    await closeQuietly(rotor);
    throw error;
  }

  return async () => {
    await stopApp(app);
    await closeQuietly(control);
    await closeQuietly(stable);
    await closeQuietly(rotor);
    try {
      fs.copyFileSync(E2E_APP_LOG, path.resolve(process.cwd(), "test-results", "e2e-app.log"));
    } catch {
      // The log may be absent when startup failed before spawning.
    }
    fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
  };
}

async function waitForHealth(app: ChildProcess): Promise<void> {
  const deadline = Date.now() + 120_000;
  let lastError = "health endpoint was not reached";

  while (Date.now() < deadline) {
    if (app.exitCode !== null) {
      throw new Error(
        `Next app exited with code ${app.exitCode}\n${tailLog()}\nADMIN_PASSWORD present: ${E2E_ADMIN_PASSWORD.length > 0}\nSESSION_SECRET present: ${E2E_SESSION_SECRET.length >= 32}`,
      );
    }

    try {
      const response = await fetch(`${E2E_BASE_URL}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        const body = (await response.json()) as { status?: string };
        if (body.status === "ok") {
          return;
        }
        lastError = `health returned ${JSON.stringify(body)}`;
      } else {
        lastError = `health returned HTTP ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    await sleep(500);
  }

  throw new Error(`Next app did not become healthy: ${lastError}\n${tailLog()}`);
}

function tailLog(): string {
  try {
    return fs.readFileSync(E2E_APP_LOG, "utf8").split(/\r?\n/).slice(-80).join("\n");
  } catch {
    return "(no app log)";
  }
}

async function stopApp(app: ChildProcess | undefined): Promise<void> {
  if (app === undefined || app.pid === undefined || app.exitCode !== null) {
    return;
  }

  try {
    process.kill(-app.pid, "SIGTERM");
  } catch {
    app.kill("SIGTERM");
  }

  if (await waitForExit(app, 10_000)) {
    return;
  }

  try {
    process.kill(-app.pid, "SIGKILL");
  } catch {
    app.kill("SIGKILL");
  }
  await waitForExit(app, 5_000);
}

function waitForExit(app: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (app.exitCode !== null) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      app.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();

    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };

    app.once("exit", onExit);
  });
}

async function closeQuietly(handle: { close(): Promise<void> } | undefined): Promise<void> {
  if (handle === undefined) {
    return;
  }

  try {
    await handle.close();
  } catch {
    // Best-effort teardown.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertPortFree(port: number, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        reject(
          new Error(
            `${label} port ${port} is already in use. Stop the stale process before running Playwright.`,
          ),
        );
        return;
      }
      reject(error);
    });
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => resolve());
    });
  });
}

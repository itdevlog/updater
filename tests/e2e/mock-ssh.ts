import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import ssh2 from "ssh2";
import type { Connection, Server as SshServer, ServerChannel, SFTPWrapper } from "ssh2";

const { Server, utils } = ssh2 as typeof import("ssh2");

export type MockScenario = "default" | "slow-check" | "slow-apply" | "fail-build" | "disconnect";

const SCENARIOS: readonly MockScenario[] = [
  "default",
  "slow-check",
  "slow-apply",
  "fail-build",
  "disconnect",
];

export interface MockCommandResult {
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  code?: number;
  signal?: string;
  delayMs?: number;
  keepOpen?: boolean;
  disconnect?: boolean;
}

export type MockCommandHandler = (
  command: string,
  scenario: MockScenario,
) => MockCommandResult | void;

export interface MockSshServerOptions {
  handler?: MockCommandHandler;
  files?: Record<string, string | Buffer>;
  /** Fixed port for cross-process E2E use; tests default to an ephemeral port. */
  port?: number;
  /** Accept password authentication for this exact username/password pair. */
  passwordAuth?: { username: string; password: string };
}

export interface MockSshServer {
  readonly port: number;
  readonly hostKey: Buffer;
  readonly fingerprint: string;
  readonly authAttempts: number;
  readonly commands: string[];
  scenario: MockScenario;
  close(): Promise<void>;
  rotateHostKey(): Promise<void>;
  dropConnections(): void;
  resetStats(): void;
}

interface HostKey {
  privateKey: string;
  publicKey: Buffer;
  fingerprint: string;
}

interface ControlInstance {
  name: string;
  server: MockSshServer;
}

export function fingerprintFromKey(key: Buffer): string {
  const digest = createHash("sha256").update(key).digest("base64");

  return `SHA256:${digest.replace(/=+$/, "")}`;
}

function createHostKey(): HostKey {
  const privateKey = utils.generateKeyPairSync("ed25519").private;
  const parsed = utils.parseKey(privateKey);

  if (parsed instanceof Error) {
    throw parsed;
  }

  const publicKey = parsed.getPublicSSH();

  return {
    privateKey,
    publicKey,
    fingerprint: fingerprintFromKey(publicKey),
  };
}

function delay(ms: number): void {
  const timer = setTimeout(() => undefined, ms);
  timer.unref?.();
}

export async function startMockSshServer(
  options: MockSshServerOptions = {},
): Promise<MockSshServer> {
  const files: Record<string, Buffer> = Object.fromEntries(
    Object.entries(options.files ?? {}).map(([name, content]) => [
      name,
      Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"),
    ]),
  );
  const commands: string[] = [];
  const connections = new Set<Connection>();
  let authAttempts = 0;
  let host = createHostKey();
  let port = 0;
  let scenario: MockScenario = "default";
  let server: SshServer;

  function dropConnections(): void {
    for (const connection of connections) {
      const socket = (connection as unknown as { _sock?: { destroy(): void } })._sock;
      socket?.destroy();
    }
    connections.clear();
  }

  function handleExec(command: string, channel: ServerChannel): void {
    let result: MockCommandResult = {};

    try {
      result = options.handler?.(command, scenario) ?? {};
    } catch (error) {
      channel.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      channel.exit(1);
      channel.end();
      return;
    }

    if (result.stdout !== undefined) {
      channel.write(result.stdout);
    }
    if (result.stderr !== undefined) {
      channel.stderr.write(result.stderr);
    }

    if (result.disconnect === true) {
      setTimeout(() => dropConnections(), Math.max(result.delayMs ?? 10, 0));
      return;
    }
    if (result.keepOpen === true) {
      return;
    }

    const finish = (): void => {
      if (result.signal !== undefined) {
        channel.exit(result.signal, false, "");
      } else {
        channel.exit(result.code ?? 0);
      }
      channel.end();
    };

    if (result.delayMs !== undefined && result.delayMs > 0) {
      setTimeout(finish, result.delayMs);
    } else {
      finish();
    }
  }

  function serveSftp(sftp: SFTPWrapper): void {
    const handles = new Map<string, Buffer>();
    let nextHandle = 1;

    sftp.on("OPEN", (requestId, filename) => {
      const content = files[filename];

      if (content === undefined) {
        sftp.status(requestId, utils.sftp.STATUS_CODE.NO_SUCH_FILE);
        return;
      }

      const handle = Buffer.from(`h${nextHandle}`, "utf8");
      nextHandle += 1;
      handles.set(handle.toString("hex"), content);
      sftp.handle(requestId, handle);
    });

    sftp.on("READ", (requestId, handle, offset, length) => {
      const content = handles.get(handle.toString("hex"));

      if (content === undefined) {
        sftp.status(requestId, utils.sftp.STATUS_CODE.FAILURE);
        return;
      }

      const start = Number(offset);

      if (start >= content.length) {
        sftp.status(requestId, utils.sftp.STATUS_CODE.EOF);
        return;
      }

      sftp.data(requestId, content.subarray(start, Math.min(start + length, content.length)));
    });

    sftp.on("CLOSE", (requestId, handle) => {
      handles.delete(handle.toString("hex"));
      sftp.status(requestId, utils.sftp.STATUS_CODE.OK);
    });
  }

  function createServer(): SshServer {
    const instance = new Server(
      {
        hostKeys: [host.privateKey],
        keepaliveInterval: 5_000,
        keepaliveCountMax: 3,
      },
      (connection) => {
        connections.add(connection);
        connection.on("close", () => connections.delete(connection));
        connection.on("error", () => connections.delete(connection));

        connection.on("authentication", (context) => {
          authAttempts += 1;

          if (context.method === "password") {
            const expected = options.passwordAuth;

            if (
              expected !== undefined &&
              context.username === expected.username &&
              context.password === expected.password
            ) {
              context.accept();
            } else {
              context.reject(["password", "publickey"]);
            }
            return;
          }

          if (context.method === "publickey") {
            context.accept();
          } else {
            context.reject(["publickey", "password"]);
          }
        });

        connection.on("session", (acceptSession) => {
          const session = acceptSession();

          session.on("exec", (acceptExec, _rejectExec, info) => {
            commands.push(info.command);
            handleExec(info.command, acceptExec());
          });

          session.on("sftp", (acceptSftp) => {
            serveSftp(acceptSftp());
          });
        });
      },
    );

    instance.on("error", () => {
      // Client-side assertions observe failures; keep the fixture alive.
    });

    return instance;
  }

  function listen(listenPort: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        port = (server.address() as AddressInfo).port;
        resolve();
      };

      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(listenPort, "127.0.0.1");
    });
  }

  async function closeServer(): Promise<void> {
    dropConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  server = createServer();
  await listen(options.port ?? 0);

  return {
    get port() {
      return port;
    },
    get hostKey() {
      return host.publicKey;
    },
    get fingerprint() {
      return host.fingerprint;
    },
    get authAttempts() {
      return authAttempts;
    },
    get scenario() {
      return scenario;
    },
    set scenario(value: MockScenario) {
      scenario = value;
    },
    commands,
    async close() {
      await closeServer();
    },
    async rotateHostKey() {
      await closeServer();
      host = createHostKey();
      server = createServer();
      await listen(port);
    },
    dropConnections,
    resetStats() {
      authAttempts = 0;
      commands.length = 0;
      scenario = "default";
    },
  };
}

export interface MockControlServer {
  close(): Promise<void>;
}

/**
 * Local-only HTTP control plane for the Playwright suite. Tests change the
 * deterministic mock scenario, rotate a host key and inspect executed commands
 * without granting the application any test-only endpoints.
 */
export async function startMockControlServer(
  instances: ControlInstance[],
  port: number,
): Promise<MockControlServer> {
  const byName = new Map(instances.map((entry) => [entry.name, entry.server]));

  const http = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const instance = byName.get(url.searchParams.get("instance") ?? "");

      if (request.method === "GET" && url.pathname === "/health") {
        return json(response, 200, { ok: true });
      }

      if (request.method === "POST" && url.pathname === "/scenario") {
        const body = await readJson(request);
        const target = byName.get(String(body.instance ?? ""));
        const next = String(body.scenario ?? "");
        if (target === undefined || !SCENARIOS.includes(next as MockScenario)) {
          return json(response, 400, { error: "invalid scenario request" });
        }
        target.scenario = next as MockScenario;
        return json(response, 200, { instance: body.instance, scenario: next });
      }

      if (request.method === "POST" && url.pathname === "/rotate") {
        const body = await readJson(request);
        const target = byName.get(String(body.instance ?? ""));
        if (target === undefined) {
          return json(response, 404, { error: "unknown instance" });
        }
        await target.rotateHostKey();
        return json(response, 200, { fingerprint: target.fingerprint });
      }

      if (request.method === "POST" && url.pathname === "/reset") {
        const body = await readJson(request);
        const target = byName.get(String(body.instance ?? ""));
        if (target === undefined) {
          return json(response, 404, { error: "unknown instance" });
        }
        target.resetStats();
        return json(response, 200, { ok: true });
      }

      if (request.method === "GET" && url.pathname === "/state") {
        if (instance === undefined) {
          return json(response, 404, { error: "unknown instance" });
        }
        return json(response, 200, {
          fingerprint: instance.fingerprint,
          authAttempts: instance.authAttempts,
          scenario: instance.scenario,
          commands: instance.commands,
        });
      }

      return json(response, 404, { error: "not found" });
    } catch (error) {
      return json(response, 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, "127.0.0.1", () => {
      http.off("error", reject);
      resolve();
    });
  });

  return {
    close: () =>
      new Promise<void>((resolve) => {
        http.close(() => resolve());
      }),
  };
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        resolve(
          typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {},
        );
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

/** Deterministic command responses shared by all E2E SSH scenarios. */
export function defaultMockHandler(
  command: string,
  scenario: MockScenario,
): MockCommandResult | void {
  if (command.includes("id -u")) {
    return { stdout: "0\n" };
  }

  if (command.includes("/etc/os-release")) {
    return { stdout: 'NAME="Ubuntu"\nVERSION_ID="24.04"\n' };
  }

  if (command.includes("command -v docker")) {
    return { stdout: "/usr/bin/docker\n" };
  }
  if (command.includes("docker --version")) {
    return { stdout: "Docker version 27.0.3, build mock\n" };
  }
  if (command.includes("docker compose version")) {
    return { stdout: "Docker Compose version v2.29.1\n" };
  }
  if (command.includes("command -v systemctl")) {
    return { stdout: "/usr/bin/systemctl\n" };
  }
  if (command.includes("command -v apt-get")) {
    return { stdout: "/usr/bin/apt-get\n" };
  }

  if (command.includes("docker compose ls --all --format json")) {
    return {
      stdout: JSON.stringify([
        { Name: "shop", Status: "running(2)", ConfigFiles: "/srv/shop/compose.yaml" },
      ]),
    };
  }
  if (command.includes(" config --format json")) {
    return {
      stdout: JSON.stringify({
        name: "shop",
        services: {
          web: { image: "nginx:1" },
        },
      }),
    };
  }
  if (command.includes("docker info --format")) {
    return { stdout: "x86_64\n" };
  }
  if (command.includes("docker image inspect")) {
    return {
      stdout: '["nginx:1@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
    };
  }
  if (command.includes("docker manifest inspect")) {
    return {
      stdout: JSON.stringify({
        digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        manifests: [
          {
            digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            platform: { architecture: "amd64", os: "linux" },
          },
        ],
      }),
    };
  }
  if (command.includes("docker ps -a --format")) {
    return {
      stdout:
        JSON.stringify({
          ID: "container-1",
          Names: "standalone",
          Image: "nginx:1",
          State: "running",
          Labels: "",
        }) + "\n",
    };
  }

  if (command.includes("systemctl list-units")) {
    return {
      stdout:
        "demo-app.service loaded active running Demo App\n" +
        "uptime-agent.service loaded active running Uptime Agent\n",
    };
  }
  if (command.includes("systemctl show")) {
    if (command.includes("demo-app.service")) {
      return {
        stdout:
          "Id=demo-app.service\nWorkingDirectory=/srv/live-app\nActiveState=active\nSubState=running\nExecMainStartTimestamp=Mon 2026-11-30 10:00:00 UTC\nFragmentPath=/etc/systemd/system/demo-app.service\n",
      };
    }
    if (command.includes("uptime-agent.service")) {
      return {
        stdout:
          "Id=uptime-agent.service\nWorkingDirectory=/opt/uptime-agent\nActiveState=active\nSubState=running\nExecMainStartTimestamp=Mon 2026-11-30 10:00:00 UTC\nFragmentPath=/etc/systemd/system/uptime-agent.service\n",
      };
    }
  }
  if (command.includes("systemctl is-active")) {
    return { stdout: "active\n" };
  }
  if (command.includes("systemctl restart") || command.includes("systemctl status")) {
    return { stdout: "" };
  }

  if (command.includes("find '/srv'")) {
    return {
      stdout: "/srv/live-app/.git\n/srv/badbuild/.git\n/srv/bulk-git/.git\n",
    };
  }
  if (command.includes("find '/opt'") || command.includes("find '/home'")) {
    return { stdout: "" };
  }

  if (command.includes("out=$(git -C") && command.includes("status --porcelain=v1")) {
    return { stdout: "" };
  }
  if (command.includes("git -C") && command.includes("status --porcelain=v1 --branch")) {
    return { stdout: "## main...origin/main\n" };
  }
  if (command.includes("git -C") && command.includes("remote get-url origin")) {
    return { stdout: "git@example.invalid:demo/app.git\n" };
  }
  if (command.includes("git -C") && command.includes("rev-parse HEAD")) {
    return { stdout: "abcdef0123456789abcdef0123456789abcdef01\n" };
  }
  if (command.includes("git -C") && command.includes("fetch --prune")) {
    return { stdout: "", ...(scenario === "slow-check" ? { delayMs: 15_000 } : {}) };
  }
  if (command.includes("rev-parse --short HEAD")) {
    return { stdout: "abc1234\n" };
  }
  if (command.includes("rev-list --left-right --count")) {
    return { stdout: "0\t2\n" };
  }
  if (command.includes("rev-parse --short @{u}")) {
    return { stdout: "def5678\n" };
  }
  if (command.includes(" log --format=")) {
    return {
      stdout:
        "def5678\tfeat: refresh dashboard\t2026-11-30T10:00:00+00:00\n" +
        "def5679\tfix: compose pull\t2026-11-29T10:00:00+00:00\n",
    };
  }
  if (command.includes("git -C") && command.includes("pull --ff-only")) {
    if (scenario === "disconnect") {
      return { disconnect: true, delayMs: 10 };
    }
    return {
      stdout: "Updating abc1234..def5678\nFast-forward\n",
      ...(scenario === "slow-apply" ? { delayMs: 4_000 } : {}),
    };
  }
  if (command.includes("npm ci && npm run build") || command.includes("npm run build")) {
    if (scenario === "fail-build") {
      return {
        stderr: "npm ERR! build failed: Type error in src/index.ts\n",
        code: 1,
      };
    }
    return { stdout: "Build completed successfully\n" };
  }

  if (command.includes("update-agent")) {
    return { stdout: "agent updated\n" };
  }
  if (command.includes("docker compose") && command.includes(" pull")) {
    return {
      stdout: "Pulled\n",
      ...(scenario === "slow-apply" ? { delayMs: 4_000 } : {}),
    };
  }
  if (command.includes("docker compose") && command.includes(" build")) {
    return { stdout: "Built\n" };
  }
  if (command.includes("docker compose") && command.includes(" up -d")) {
    return { stdout: "Started\n" };
  }
  if (command.includes("docker compose") && command.includes(" ps --format json")) {
    return { stdout: JSON.stringify([{ Service: "web", State: "running" }]) };
  }

  return { stdout: "" };
}

export function rotorMockHandler(command: string): MockCommandResult | void {
  if (command.includes("id -u")) {
    return { stdout: "0\n" };
  }

  return { stdout: "" };
}

export { delay };

import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";

import ssh2, { type Connection, type ServerChannel, type SFTPWrapper } from "ssh2";

const { Server, utils } = ssh2;

import type { E2eSshInfo } from "./env";

export interface E2eMockSshServer extends E2eSshInfo {
  /** OpenSSH-format ed25519 private key accepted by the mock server. */
  clientKey: string;
  close: () => Promise<void>;
}

interface CommandResult {
  stdout?: string;
  stderr?: string;
  code?: number;
}

const OS_RELEASE = `NAME="Ubuntu"
VERSION="24.04.1 LTS (Noble Numbat)"
ID=ubuntu
ID_LIKE=debian
PRETTY_NAME="Ubuntu 24.04.1 LTS"
VERSION_ID="24.04"
`;

const APT_SIMULATION = `Reading package lists...
Building dependency tree...
The following packages will be upgraded:
  curl openssl
2 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.
Inst curl [8.5.0-2ubuntu10.1] (8.5.0-2ubuntu10.6 Ubuntu:24.04/noble-updates [amd64])
Inst openssl [3.0.13-1~deb12u1] (3.0.13-1~deb12u2 Debian-Security:12/stable-security [amd64])
`;

const COMPOSE_CONFIG = JSON.stringify({
  name: "sample-app",
  services: {
    web: { image: "nginx:1.27" },
  },
});

const COMPOSE_LS = JSON.stringify([
  {
    Name: "sample-app",
    Status: "running(1)",
    ConfigFiles: "/opt/sample-app/docker-compose.yml",
  },
]);

const DOCKER_PS = [
  '{"ID":"web123","Names":"/sample-app-web-1","Image":"nginx:1.27","State":"running","Status":"Up 2 hours","Labels":"com.docker.compose.project=sample-app,com.docker.compose.service=web"}',
  '{"ID":"worker456","Names":"/legacy-worker","Image":"redis:7","State":"running","Status":"Up 3 days","Labels":""}',
].join("\n");

const SYSTEMD_UNITS = "  sample.service loaded active running Sample API\n";

const SYSTEMD_SCAN_SHOW = `Id=sample.service
FragmentPath=/etc/systemd/system/sample.service
WorkingDirectory=/opt/sample
ExecStart=/usr/bin/node server.js
`;

const SYSTEMD_CHECK_SHOW = `ActiveState=active
SubState=running
ExecMainStartTimestamp=Fri 2026-11-28 10:00:00 UTC
`;

const LOCAL_DIGEST_OLD = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const LOCAL_DIGEST_NEW = "sha256:2222222222222222222222222222222222222222222222222222222222222222";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function publicBlob(privateKey: string): Buffer {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) {
    throw parsed;
  }
  return parsed.getPublicSSH();
}

function fingerprint(blob: Buffer): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

/**
 * A real `ssh2.Server` that emulates the small Debian/Ubuntu surface the
 * dashboard needs: scan probes, digest checks, a Compose update and apt.
 * Every response is fixed; no real host is ever contacted.
 */
export async function startMockSshServer(): Promise<E2eMockSshServer> {
  const hostPair = utils.generateKeyPairSync("ed25519");
  const clientPair = utils.generateKeyPairSync("ed25519");
  const hostBlob = publicBlob(hostPair.private);
  const clientBlob = publicBlob(clientPair.private);

  let composePulled = false;

  const connections = new Set<Connection>();

  const server = new Server({ hostKeys: [hostPair.private] }, (connection) => {
    connections.add(connection);
    connection.on("close", () => connections.delete(connection));
    connection.on("error", () => connections.delete(connection));

    connection.on("authentication", (ctx) => {
      if (ctx.method === "publickey" && ctx.key.data.equals(clientBlob)) {
        ctx.accept();
        return;
      }
      ctx.reject(["publickey"]);
    });

    connection.on("ready", () => {
      connection.on("session", (accept) => {
        const session = accept();

        session.on("exec", (acceptExec, _reject, info) => {
          const stream = acceptExec();
          void handleCommand(info.command, stream);
        });

        session.on("sftp", (acceptSftp) => {
          serveSftp(acceptSftp());
        });
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const port = (server.address() as AddressInfo).port;

  async function handleCommand(command: string, stream: ServerChannel): Promise<void> {
    try {
      const result = await respond(command, stream);
      if (result === null) {
        return;
      }
      if (result.stdout !== undefined) {
        stream.write(result.stdout);
      }
      if (result.stderr !== undefined) {
        stream.stderr.write(result.stderr);
      }
      stream.exit(result.code ?? 0);
      stream.end();
    } catch (error) {
      stream.stderr.write(error instanceof Error ? error.message : String(error));
      stream.exit(1);
      stream.end();
    }
  }

  async function respond(command: string, stream: ServerChannel): Promise<CommandResult | null> {
    if (command.includes("__UPDATER_UID__")) {
      return { stdout: "__UPDATER_UID__0\n" };
    }
    if (command.includes("command -v docker")) {
      return { stdout: "/usr/bin/docker\n" };
    }
    if (command.includes("command -v systemctl")) {
      return { stdout: "/usr/bin/systemctl\n" };
    }
    if (command.includes("command -v apt-get")) {
      return { stdout: "/usr/bin/apt-get\n" };
    }
    if (command.includes("docker --version")) {
      return { stdout: "Docker version 27.1.1, build abcdef0\n" };
    }
    if (command.includes("docker compose version")) {
      return { stdout: "Docker Compose version v2.29.1\n" };
    }
    if (command.includes("docker compose ls")) {
      return { stdout: `${COMPOSE_LS}\n` };
    }
    if (command.includes("docker info --format")) {
      return { stdout: "x86_64\n" };
    }
    if (command.includes("docker image inspect")) {
      const newDigest = command.includes("nginx") && composePulled;
      return {
        stdout: `${JSON.stringify([
          `${command.includes("redis") ? "redis" : "nginx"}@${newDigest ? LOCAL_DIGEST_NEW : LOCAL_DIGEST_OLD}`,
        ])}\n`,
      };
    }
    if (command.includes("docker manifest inspect")) {
      return {
        stdout: `${JSON.stringify([
          {
            Ref: command.includes("redis")
              ? "docker.io/library/redis:7"
              : "docker.io/library/nginx:1.27",
            Descriptor: {
              digest: LOCAL_DIGEST_NEW,
              platform: { architecture: "amd64", os: "linux" },
            },
          },
        ])}\n`,
      };
    }
    if (command.includes("compose") && command.includes("config --format json")) {
      return { stdout: `${COMPOSE_CONFIG}\n` };
    }
    if (command.includes("compose") && command.includes("pull")) {
      stream.write("sample-app-web-1 Pulling\n");
      await delay(150);
      composePulled = true;
      return { stdout: "sample-app-web-1 Pulled\n" };
    }
    if (command.includes("compose") && command.includes("build")) {
      return { stdout: "sample-app-web-1 Built\n" };
    }
    if (command.includes("compose") && command.includes("up -d")) {
      await delay(200);
      return { stdout: "Container sample-app-web-1  Started\n" };
    }
    if (command.includes("compose") && command.includes("ps --format json")) {
      return { stdout: '[{"Service":"web","State":"running"}]\n' };
    }
    if (command.includes("docker ps -a")) {
      return { stdout: `${DOCKER_PS}\n` };
    }
    if (command.includes("systemctl list-units")) {
      return { stdout: SYSTEMD_UNITS };
    }
    if (
      command.includes("systemctl show") &&
      command.includes("--property=Id,FragmentPath,WorkingDirectory,ExecStart")
    ) {
      return { stdout: SYSTEMD_SCAN_SHOW };
    }
    if (
      command.includes("systemctl show") &&
      command.includes("--property=ActiveState,SubState,ExecMainStartTimestamp")
    ) {
      return { stdout: SYSTEMD_CHECK_SHOW };
    }
    if (command.includes("systemctl is-active")) {
      return { stdout: "active\n" };
    }
    if (command.includes("systemctl restart")) {
      return { stdout: "" };
    }
    if (command.includes("systemctl status")) {
      return { stdout: "● sample.service - Sample API\n   Active: active (running)\n" };
    }
    if (command.includes("find ")) {
      return { stdout: "" };
    }
    if (command.includes("git -C")) {
      if (command.includes("status --porcelain=v1")) {
        return { stdout: "" };
      }
      if (command.includes("rev-list --left-right --count")) {
        return { stdout: "0\t0\n" };
      }
      if (command.includes("rev-parse --short")) {
        return { stdout: "abc1234\n" };
      }
      if (command.includes("rev-parse --abbrev-ref HEAD")) {
        return { stdout: "main\n" };
      }
      if (command.includes("rev-parse HEAD")) {
        return { stdout: "abc1234def5678\n" };
      }
      if (command.includes("config --get remote.origin.url")) {
        return { stdout: "git@example.com:demo.git\n" };
      }
      return { stdout: "" };
    }
    if (command.includes("apt-get update")) {
      return { stdout: "Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease\n" };
    }
    if (command.includes("apt-get -s upgrade")) {
      return { stdout: APT_SIMULATION };
    }
    if (command.includes("apt-get") && command.includes("upgrade")) {
      return { stdout: "2 upgraded, 0 newly installed, 0 to remove.\n" };
    }
    if (command.includes("test -f /var/run/reboot-required")) {
      return { code: 1 };
    }
    if (command.includes("test -e ")) {
      return { code: 1 };
    }

    return { stderr: `mock ssh: unsupported command: ${command}\n`, code: 127 };
  }

  return {
    port,
    fingerprint: fingerprint(hostBlob),
    clientKey: clientPair.private,
    close: async () => {
      for (const connection of connections) {
        connection.end();
      }
      const closable = server as unknown as { closeAllConnections?: () => void };
      closable.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function serveSftp(sftp: SFTPWrapper): void {
  const files = new Map<string, Buffer>([["/etc/os-release", Buffer.from(OS_RELEASE)]]);
  const handles = new Map<number, { path: string; content: Buffer }>();
  let nextHandle = 1;

  sftp.on("OPEN", (reqid, filename) => {
    const content = files.get(filename);
    if (content === undefined) {
      sftp.status(reqid, 2);
      return;
    }
    const handle = Buffer.alloc(4);
    const id = nextHandle++;
    handle.writeUInt32BE(id, 0);
    handles.set(id, { path: filename, content });
    sftp.handle(reqid, handle);
  });

  sftp.on("READ", (reqid, handle, offset, length) => {
    const file = lookup(handles, handle);
    if (file === undefined) {
      sftp.status(reqid, 4);
      return;
    }
    if (offset >= file.content.length) {
      sftp.status(reqid, 1);
      return;
    }
    sftp.data(reqid, file.content.subarray(offset, offset + length));
  });

  const sendAttrs = (reqid: number, path: string) => {
    const content = files.get(path);
    if (content === undefined) {
      sftp.status(reqid, 2);
      return;
    }
    sftp.attrs(reqid, {
      mode: 0o100644,
      uid: 0,
      gid: 0,
      size: content.length,
      atime: Date.now(),
      mtime: Date.now(),
    });
  };

  sftp.on("STAT", sendAttrs);
  sftp.on("LSTAT", sendAttrs);
  sftp.on("FSTAT", (reqid, handle) => {
    const file = lookup(handles, handle);
    if (file === undefined) {
      sftp.status(reqid, 4);
      return;
    }
    sendAttrs(reqid, file.path);
  });
  sftp.on("REALPATH", (reqid, path) => {
    sftp.name(reqid, [
      {
        filename: path,
        longname: path,
        attrs: { mode: 0o100644, uid: 0, gid: 0, size: 0, atime: Date.now(), mtime: Date.now() },
      },
    ]);
  });
  sftp.on("CLOSE", (reqid, handle) => {
    const id = readHandle(handle);
    if (id === null || !handles.delete(id)) {
      sftp.status(reqid, 4);
      return;
    }
    sftp.status(reqid, 0);
  });
  sftp.on("FSETSTAT", (reqid) => sftp.status(reqid, 0));
}

function readHandle(handle: Buffer): number | null {
  return handle.length === 4 ? handle.readUInt32BE(0) : null;
}

function lookup(
  handles: Map<number, { path: string; content: Buffer }>,
  handle: Buffer,
): { path: string; content: Buffer } | undefined {
  const id = readHandle(handle);
  return id === null ? undefined : handles.get(id);
}

import type { AddressInfo } from "node:net";
import { Server, utils, type Connection, type ServerChannel, type SFTPWrapper } from "ssh2";
import { fingerprintFromKey } from "@/lib/ssh/fingerprint";

export interface MockCommandResult {
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  code?: number;
  /** Signal name without the SIG prefix, e.g. "KILL" or "SEGV". */
  signal?: string;
  /** Optional core-dump flag sent with an exit-signal. */
  coreDumped?: boolean;
  /** Optional description sent with an exit-signal. */
  signalDescription?: string;
  /** Delay before exit/end (and before a disconnect). */
  delayMs?: number;
  /** Leave the channel open so the client can time out. */
  keepOpen?: boolean;
  /** Abruptly drop the TCP connection instead of sending an exit status. */
  disconnect?: boolean;
}

export type MockCommandHandler = (
  command: string,
  stream: ServerChannel,
) => MockCommandResult | void;

export interface MockSshServerOptions {
  handler?: MockCommandHandler;
  /** Remote paths served through SFTP. */
  files?: Record<string, string | Buffer>;
  /** Pre-generated OpenSSH ed25519 private key. */
  hostKey?: string;
  /** Delay successful public-key acceptance to exercise in-flight races. */
  authDelayMs?: number;
  /** Accept password authentication for this exact username/password pair. */
  passwordAuth?: { username: string; password: string };
}

export interface MockSshServer {
  readonly port: number;
  readonly hostKey: Buffer;
  readonly fingerprint: string;
  readonly authAttempts: number;
  readonly passwordAttempts: number;
  readonly commands: string[];
  readonly files: Record<string, Buffer>;
  readonly activeSftpSessions: number;
  close(): Promise<void>;
  rotateHostKey(): Promise<void>;
  dropConnections(): void;
}

interface HostKey {
  privateKey: string;
  publicKey: Buffer;
  fingerprint: string;
}

function createHostKey(privateKey?: string): HostKey {
  let key = privateKey;
  let parsed = key === undefined ? new Error("missing host key") : utils.parseKey(key);

  // A rare crypto/generation failure under parallel test load should not make
  // the fixture flaky; retry fresh keys before failing the test. The retry must
  // not depend on `key` still being undefined, because the first attempt
  // assigns it.
  for (
    let attempt = 0;
    parsed instanceof Error && privateKey === undefined && attempt < 5;
    attempt += 1
  ) {
    key = utils.generateKeyPairSync("ed25519").private;
    parsed = utils.parseKey(key);
  }

  if (key === undefined || parsed instanceof Error) {
    throw parsed instanceof Error ? parsed : new Error("Failed to create host key");
  }

  const publicKey = parsed.getPublicSSH();

  return {
    privateKey: key,
    publicKey,
    fingerprint: fingerprintFromKey(publicKey),
  };
}

/**
 * A real in-process SSH server for integration tests. It accepts publickey
 * authentication, serves commands through the supplied handler and counts
 * every authentication request (including `none`) and every exec request.
 */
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
  let passwordAttempts = 0;
  let activeSftpSessions = 0;
  let host = createHostKey(options.hostKey);
  let port = 0;
  let server: Server;

  function dropConnections(): void {
    for (const connection of connections) {
      const socket = (connection as unknown as { _sock?: { destroy(): void } })._sock;
      socket?.destroy();
    }
    connections.clear();
  }

  function scheduleDisconnect(delayMs: number | undefined): void {
    setTimeout(() => dropConnections(), Math.max(delayMs ?? 10, 0));
  }

  function handleExec(command: string, channel: ServerChannel): void {
    let result: MockCommandResult = {};

    try {
      result = options.handler?.(command, channel) ?? {};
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
      scheduleDisconnect(result.delayMs);
      return;
    }
    if (result.keepOpen === true) {
      return;
    }

    const finish = (): void => {
      if (result.signal !== undefined) {
        channel.exit(result.signal, result.coreDumped ?? false, result.signalDescription ?? "");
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

  function createServer(): Server {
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
            passwordAttempts += 1;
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
            const accept = (): void => {
              try {
                context.accept();
              } catch {
                // The peer may have gone away while the test delayed auth.
              }
            };

            if (options.authDelayMs !== undefined && options.authDelayMs > 0) {
              setTimeout(accept, options.authDelayMs);
            } else {
              accept();
            }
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
            const sftp = acceptSftp();
            let closed = false;
            const closeSession = (): void => {
              if (closed) {
                return;
              }
              closed = true;
              activeSftpSessions -= 1;
            };

            activeSftpSessions += 1;
            sftp.once("end", closeSession);
            sftp.once("close", closeSession);
            sftp.once("error", closeSession);
            serveSftp(sftp);
          });
        });
      },
    );

    instance.on("error", () => {
      // Errors are observed through client-side tests; keep the fixture alive.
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
  await listen(0);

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
    get passwordAttempts() {
      return passwordAttempts;
    },
    get activeSftpSessions() {
      return activeSftpSessions;
    },
    commands,
    files,
    close: closeServer,
    async rotateHostKey() {
      await closeServer();
      host = createHostKey();
      server = createServer();
      await listen(port);
    },
    dropConnections,
  };
}

import type { AddressInfo } from "node:net";

import { Server, utils, type Connection, type ServerChannel, type SFTPWrapper } from "ssh2";

import { fingerprintFromKey } from "@/lib/ssh/fingerprint";

/** Result written to the exec channel when a handler returns an object. */
export interface MockCommandResult {
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  code?: number;
}

/**
 * Handles one exec request. Receives the raw remote command (already wrapped in
 * `bash -lc ...` by the production executor). Return a result to have the mock
 * server write it and close the channel, or return nothing to keep the stream
 * open and write/close it yourself (needed for streaming and timeout tests).
 */
export type MockCommandHandler = (
  command: string,
  stream: ServerChannel,
) => void | MockCommandResult | Promise<void | MockCommandResult>;

export interface MockSshServerOptions {
  handler: MockCommandHandler;
  /** In-memory files exposed through the SFTP subsystem, keyed by absolute path. */
  files?: Record<string, string | Buffer>;
  /** Reject every authentication attempt to exercise SSH_AUTH_FAILED. */
  rejectAuth?: boolean;
  /** Never respond to SFTP READ requests, to exercise client timeouts/aborts. */
  hangSftpReads?: boolean;
  /** Called when an SFTP READ request arrives (used to time a client abort). */
  onSftpRead?: () => void;
}

export interface MockSshServer {
  port: number;
  /** Raw ed25519 host key blob as sent during the SSH handshake. */
  hostKey: Buffer;
  /** OpenSSH SHA256 fingerprint of `hostKey`. */
  fingerprint: string;
  /** OpenSSH-format ed25519 private key accepted by the mock server. */
  clientKey: string;
  /** Current number of open TCP connections (used to verify cleanup). */
  activeConnections: () => number;
  close: () => Promise<void>;
}

const SFTP_OK = 0;
const SFTP_EOF = 1;
const SFTP_NO_SUCH_FILE = 2;
const SFTP_FAILURE = 4;
const S_IFREG = 0o100000;

/**
 * Starts a real `ssh2.Server` used by integration tests. It records the host
 * key, accepts only the generated client public key, and serves commands/SFTP
 * from memory.
 */
export async function startMockSshServer(options: MockSshServerOptions): Promise<MockSshServer> {
  const hostPair = utils.generateKeyPairSync("ed25519");
  const hostKey = parsedPublicBlob(hostPair.private);
  const clientPair = utils.generateKeyPairSync("ed25519");
  const clientPublicKey = parsedPublicBlob(clientPair.private);
  const files = new Map<string, Buffer>();
  for (const [name, content] of Object.entries(options.files ?? {})) {
    files.set(name, Buffer.isBuffer(content) ? content : Buffer.from(content));
  }

  const connections = new Set<Connection>();
  const server = new Server({ hostKeys: [hostPair.private] }, (connection) => {
    connections.add(connection);
    connection.on("close", () => connections.delete(connection));
    connection.on("error", () => connections.delete(connection));

    connection.on("authentication", (ctx) => {
      if (options.rejectAuth) {
        ctx.reject();
        return;
      }
      if (ctx.method === "publickey") {
        if (!ctx.key.data.equals(clientPublicKey)) {
          ctx.reject(["publickey"]);
          return;
        }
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
          void handleCommand(options.handler, info.command, stream);
        });

        session.on("sftp", (acceptSftp) => {
          const sftp = acceptSftp();
          serveSftp(sftp, files, {
            hangReads: options.hangSftpReads ?? false,
            onRead: options.onSftpRead,
          });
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

  return {
    port,
    hostKey,
    fingerprint: fingerprintFromKey(hostKey),
    clientKey: clientPair.private,
    activeConnections: () => connections.size,
    close: async () => {
      for (const connection of connections) {
        connection.end();
      }
      const closable = server as unknown as {
        closeAllConnections?: () => void;
      };
      if (typeof closable.closeAllConnections === "function") {
        closable.closeAllConnections();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function parsedPublicBlob(privateKey: string): Buffer {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) {
    throw parsed;
  }
  return parsed.getPublicSSH();
}

async function handleCommand(
  handler: MockCommandHandler,
  command: string,
  stream: ServerChannel,
): Promise<void> {
  try {
    const result = await handler(command, stream);
    if (!result) {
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

function serveSftp(
  sftp: SFTPWrapper,
  files: Map<string, Buffer>,
  options: { hangReads: boolean; onRead?: () => void },
): void {
  const handles = new Map<number, { path: string; content: Buffer }>();
  let nextHandle = 1;

  sftp.on("OPEN", (reqid: number, filename: string) => {
    const content = files.get(filename);
    if (content === undefined) {
      sftp.status(reqid, SFTP_NO_SUCH_FILE);
      return;
    }
    const handle = Buffer.alloc(4);
    const id = nextHandle++;
    handle.writeUInt32BE(id, 0);
    handles.set(id, { path: filename, content });
    sftp.handle(reqid, handle);
  });

  sftp.on("READ", (reqid: number, handle: Buffer, offset: number, length: number) => {
    options.onRead?.();
    if (options.hangReads) {
      return;
    }
    const file = lookupHandle(handles, handle);
    if (!file) {
      sftp.status(reqid, SFTP_FAILURE);
      return;
    }
    if (offset >= file.content.length) {
      sftp.status(reqid, SFTP_EOF);
      return;
    }
    sftp.data(reqid, file.content.subarray(offset, offset + length));
  });

  const sendAttrs = (reqid: number, path: string) => {
    const content = files.get(path);
    if (content === undefined) {
      sftp.status(reqid, SFTP_NO_SUCH_FILE);
      return;
    }
    sftp.attrs(reqid, {
      mode: S_IFREG | 0o644,
      uid: 0,
      gid: 0,
      size: content.length,
      atime: Date.now(),
      mtime: Date.now(),
    });
  };

  sftp.on("STAT", (reqid: number, path: string) => sendAttrs(reqid, path));
  sftp.on("LSTAT", (reqid: number, path: string) => sendAttrs(reqid, path));
  sftp.on("FSTAT", (reqid: number, handle: Buffer) => {
    const file = lookupHandle(handles, handle);
    if (!file) {
      sftp.status(reqid, SFTP_FAILURE);
      return;
    }
    sendAttrs(reqid, file.path);
  });
  sftp.on("REALPATH", (reqid: number, path: string) => {
    sftp.name(reqid, [
      {
        filename: path,
        longname: path,
        attrs: {
          mode: S_IFREG | 0o644,
          uid: 0,
          gid: 0,
          size: 0,
          atime: Date.now(),
          mtime: Date.now(),
        },
      },
    ]);
  });
  sftp.on("CLOSE", (reqid: number, handle: Buffer) => {
    const id = readHandle(handle);
    if (id === null || !handles.delete(id)) {
      sftp.status(reqid, SFTP_FAILURE);
      return;
    }
    sftp.status(reqid, SFTP_OK);
  });
  sftp.on("FSETSTAT", (reqid: number) => sftp.status(reqid, SFTP_OK));
}

function readHandle(handle: Buffer): number | null {
  if (handle.length !== 4) {
    return null;
  }
  return handle.readUInt32BE(0);
}

function lookupHandle(
  handles: Map<number, { path: string; content: Buffer }>,
  handle: Buffer,
): { path: string; content: Buffer } | undefined {
  const id = readHandle(handle);
  return id === null ? undefined : handles.get(id);
}

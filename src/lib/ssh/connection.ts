import { readFile } from "node:fs/promises";

import { Client, utils } from "ssh2";

import { UpdaterError } from "@/lib/errors";

import { createRemoteExecutor, type SshRemoteExecutor } from "./client";
import { fingerprintFromKey } from "./fingerprint";
import { resolveKeyPath } from "./keys";
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  type ExecResult,
  type ServerConnectionDeps,
  type ServerConnectionInput,
} from "./types";

interface OpenConnectionInput {
  host: string;
  port: number;
  username: string;
  privateKey: Buffer;
  /** `null` accepts any host key (TOFU probe). */
  expectedFingerprint: string | null;
  connectTimeoutMs: number;
  signal?: AbortSignal;
}

interface OpenConnectionResult {
  client: Client;
  fingerprint: string;
}

const ROOT_PROBE_MARKER = "__UPDATER_UID__";
const ROOT_PROBE_COMMAND = `printf '${ROOT_PROBE_MARKER}%s\\n' "$(id -u)"`;

/**
 * Reads the UID from the sentinel emitted by `ROOT_PROBE_COMMAND`. Login shells
 * may print arbitrary banner text before the command output, so the last
 * sentinel occurrence and the remainder of that line are used.
 */
function parseRootProbe(stdout: string): string | null {
  const markerIndex = stdout.lastIndexOf(ROOT_PROBE_MARKER);
  if (markerIndex === -1) {
    return null;
  }
  const rest = stdout.slice(markerIndex + ROOT_PROBE_MARKER.length);
  const lineEnd = rest.search(/[\r\n]/);
  return (lineEnd === -1 ? rest : rest.slice(0, lineEnd)).trim();
}

function sshConnectFailed(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("SSH_CONNECT_FAILED", `SSH_CONNECT_FAILED: ${message}`, { cause });
}

function sshAuthFailed(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("SSH_AUTH_FAILED", `SSH_AUTH_FAILED: ${message}`, { cause });
}

function hostKeyMismatch(expected: string | null, actual: string | undefined): UpdaterError {
  return new UpdaterError(
    "HOST_KEY_MISMATCH",
    `HOST_KEY_MISMATCH: expected ${expected ?? "(unknown)"}, got ${actual ?? "(unknown)"}`,
  );
}

function keyDecryptFailed(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("KEY_DECRYPT_FAILED", `KEY_DECRYPT_FAILED: ${message}`, {
    cause,
  });
}

function keyNotFound(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("KEY_NOT_FOUND", `KEY_NOT_FOUND: ${message}`, { cause });
}

async function loadPrivateKey(keysDir: string, keyFile: string): Promise<Buffer> {
  const keyPath = resolveKeyPath(keysDir, keyFile);

  let contents: Buffer;
  try {
    contents = await readFile(keyPath);
  } catch (error) {
    throw keyNotFound(`key file "${keyFile}" could not be read`, error);
  }

  try {
    const parsed = utils.parseKey(contents);
    if (parsed instanceof Error) {
      throw keyDecryptFailed(
        `key file "${keyFile}" cannot be used (passphrase-protected or invalid)`,
        parsed,
      );
    }
  } catch (error) {
    if (error instanceof UpdaterError) {
      throw error;
    }
    throw keyDecryptFailed(
      `key file "${keyFile}" cannot be parsed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }

  return contents;
}

function openConnection(input: OpenConnectionInput): Promise<OpenConnectionResult> {
  return new Promise<OpenConnectionResult>((resolve, reject) => {
    if (input.signal?.aborted) {
      reject(sshConnectFailed("connection aborted"));
      return;
    }

    const client = new Client();
    let fingerprint: string | undefined;
    let hostKeyMismatchSeen = false;
    let settled = false;

    const cleanup = () => {
      input.signal?.removeEventListener("abort", onAbort);
      client.removeListener("ready", onReady);
      client.removeListener("close", onClose);
      // The error listener intentionally stays attached for the lifetime of the
      // client. `settled` makes it a no-op after handshake, and keeping it
      // prevents an idle connection error from becoming an unhandled EventEmitter
      // error (which would terminate the process).
    };

    const finish = (action: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      action();
    };

    const fail = (error: UpdaterError) => {
      finish(() => {
        client.end();
        reject(error);
      });
    };

    const failureFor = (fallback: UpdaterError) =>
      hostKeyMismatchSeen ? hostKeyMismatch(input.expectedFingerprint, fingerprint) : fallback;

    function onAbort() {
      fail(sshConnectFailed("connection aborted"));
    }

    function onReady() {
      if (fingerprint === undefined) {
        fail(sshConnectFailed("server did not present a host key"));
        return;
      }
      finish(() => resolve({ client, fingerprint: fingerprint as string }));
    }

    function onClose() {
      fail(failureFor(sshConnectFailed("connection closed before authentication")));
    }

    function onError(error: Error) {
      if (hostKeyMismatchSeen) {
        fail(hostKeyMismatch(input.expectedFingerprint, fingerprint));
        return;
      }

      const level = (error as { level?: string }).level;
      if (level === "client-authentication" || /authentication/i.test(error.message)) {
        fail(sshAuthFailed(error.message, error));
        return;
      }

      fail(sshConnectFailed(error.message, error));
    }

    client.on("ready", onReady);
    client.on("error", onError);
    client.on("close", onClose);
    input.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      client.connect({
        host: input.host,
        port: input.port,
        username: input.username,
        privateKey: input.privateKey,
        readyTimeout: input.connectTimeoutMs,
        hostVerifier: (key: Buffer) => {
          fingerprint = fingerprintFromKey(key);
          if (input.expectedFingerprint === null) {
            return true;
          }
          if (fingerprint === input.expectedFingerprint) {
            return true;
          }
          hostKeyMismatchSeen = true;
          return false;
        },
      });
    } catch (error) {
      fail(
        sshConnectFailed(
          `cannot start SSH connection: ${error instanceof Error ? error.message : String(error)}`,
          error,
        ),
      );
    }
  });
}

/**
 * Connects to a server whose host key the administrator has already confirmed.
 * The connection is rejected before authentication (and therefore before any
 * command runs) when the presented fingerprint differs.
 */
export async function connectServer(
  server: ServerConnectionInput & { hostKeyFingerprint: string },
  deps: ServerConnectionDeps,
  signal?: AbortSignal,
): Promise<{ executor: SshRemoteExecutor; fingerprint: string }> {
  const privateKey = await loadPrivateKey(deps.keysDir, server.keyFile);
  const connection = await openConnection({
    host: server.host,
    port: server.port,
    username: server.username,
    privateKey,
    expectedFingerprint: server.hostKeyFingerprint,
    connectTimeoutMs: deps.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    signal,
  });

  if (connection.fingerprint !== server.hostKeyFingerprint) {
    connection.client.end();
    throw hostKeyMismatch(server.hostKeyFingerprint, connection.fingerprint);
  }

  const executor = createRemoteExecutor(connection.client, { isRoot: false, signal });

  let rootResult: ExecResult;
  try {
    rootResult = await executor.exec(ROOT_PROBE_COMMAND);
  } catch (error) {
    executor.close();
    throw error;
  }

  executor.isRoot = rootResult.code === 0 && parseRootProbe(rootResult.stdout) === "0";

  return { executor, fingerprint: connection.fingerprint };
}

/**
 * Opens a TOFU probe: accepts any host key, returns its fingerprint after the
 * handshake, and never writes server state. The connection is always closed.
 */
export async function probeServer(
  input: ServerConnectionInput,
  deps: ServerConnectionDeps,
): Promise<{ fingerprint: string }> {
  const privateKey = await loadPrivateKey(deps.keysDir, input.keyFile);
  const connection = await openConnection({
    host: input.host,
    port: input.port,
    username: input.username,
    privateKey,
    expectedFingerprint: null,
    connectTimeoutMs: deps.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
  });

  connection.client.end();
  return { fingerprint: connection.fingerprint };
}

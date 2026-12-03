import fs from "node:fs";
import { Client, utils } from "ssh2";
import { UpdaterError } from "@/lib/errors";
import { SshExecutor } from "./client";
import { fingerprintFromKey } from "./fingerprint";
import { resolveKeyPath } from "./keys";
import { validatePasswordValue } from "./password-crypto";
import type { RemoteExecutor, ServerConnectionInput } from "./types";

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const MAX_CONNECT_TIMEOUT_MS = 120_000;
const IDENTIFY_TIMEOUT_MS = 10_000;
const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_COUNT_MAX = 3;

export interface ConnectServerDeps {
  keysDir: string;
  connectTimeoutMs?: number;
  /** Resolves a stored passphrase for the key file, if one is configured. */
  keyPassphrase?: (keyFile: string) => string | undefined;
}

export interface ProbeServerDeps {
  connectTimeoutMs?: number;
}

/**
 * Opens an authenticated SSH connection only after the server host key matches
 * the confirmed fingerprint. Mismatches are rejected during the handshake,
 * before authentication or any remote command.
 */
export async function connectServer(
  server: ServerConnectionInput & { hostKeyFingerprint: string },
  deps: ConnectServerDeps,
  signal?: AbortSignal,
): Promise<{ executor: RemoteExecutor; fingerprint: string }> {
  if (signal?.aborted === true) {
    throw abortedError();
  }

  const credentials = connectionCredentials(server, deps);
  const timeoutMs = bounded(deps.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
  const client = new Client();
  const executor = new SshExecutor(client);

  return new Promise((resolve, reject) => {
    let ready = false;
    let settled = false;
    let mismatch = false;
    let fingerprint: string | undefined;

    const cleanup = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };

    const settleReject = (error: UpdaterError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      try {
        client.destroy();
      } catch {
        // The socket may already be closed.
      }
      reject(error);
    };

    const settleResolve = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ executor, fingerprint: fingerprint ?? server.hostKeyFingerprint });
    };

    const onError = (error: Error & { level?: string }): void => {
      if (!ready) {
        settleReject(connectionFailure(error, mismatch, timeoutMs));
        return;
      }

      executor.markConnectionLost(error);
    };

    const onEnd = (): void => {
      executor.markConnectionLost();

      if (!ready) {
        settleReject(
          new UpdaterError("SSH_CONNECT_FAILED", "SSH connection ended before authentication"),
        );
      }
    };

    const onClose = (): void => {
      cleanup();
      executor.markConnectionLost();

      if (!ready) {
        settleReject(
          new UpdaterError("SSH_CONNECT_FAILED", "SSH connection closed before authentication"),
        );
      }
    };

    const onTimeout = (): void => {
      const error = new UpdaterError(
        "SSH_CONNECT_FAILED",
        `SSH connection timed out after ${timeoutMs} ms`,
      );

      if (!ready) {
        settleReject(error);
        return;
      }

      executor.markConnectionLost(error);
    };

    const onAbort = (): void => {
      if (!ready) {
        settleReject(abortedError());
        return;
      }

      executor.close();
    };

    if (signal !== undefined) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    client.on("error", onError);
    client.on("end", onEnd);
    client.on("close", onClose);
    client.on("timeout", onTimeout);

    client.once("ready", () => {
      ready = true;

      void (async () => {
        try {
          const identity = await executor.exec("id -u", {
            timeoutMs: Math.min(timeoutMs, IDENTIFY_TIMEOUT_MS),
          });

          executor.setRoot(identity.stdout.trim() === "0");

          if (signal?.aborted === true) {
            executor.close();
            settleReject(abortedError());
            return;
          }
          if (fingerprint === undefined) {
            settleReject(
              new UpdaterError("SSH_CONNECT_FAILED", "SSH server did not present a host key"),
            );
            return;
          }

          settleResolve();
        } catch (error) {
          settleReject(identificationFailure(error));
        }
      })();
    });

    client.connect({
      host: server.host,
      port: server.port,
      username: server.username,
      ...(credentials.kind === "password"
        ? { password: credentials.password }
        : {
            privateKey: credentials.privateKey,
            ...(credentials.passphrase === undefined ? {} : { passphrase: credentials.passphrase }),
          }),
      readyTimeout: timeoutMs,
      keepaliveInterval: KEEPALIVE_INTERVAL_MS,
      keepaliveCountMax: KEEPALIVE_COUNT_MAX,
      hostVerifier: (key: Buffer) => {
        fingerprint = fingerprintFromKey(key);

        if (fingerprint !== server.hostKeyFingerprint) {
          mismatch = true;
          return false;
        }

        return true;
      },
    });
  });
}

/**
 * Performs a host-key-only probe: the verifier captures the fingerprint and
 * rejects the handshake, so no private key is read, no authentication method is
 * attempted, no command runs and nothing is persisted.
 */
export async function probeServer(
  input: { host: string; port: number; username: string },
  deps: ProbeServerDeps = {},
  signal?: AbortSignal,
): Promise<{ fingerprint: string }> {
  if (signal?.aborted === true) {
    throw abortedError();
  }

  const timeoutMs = bounded(deps.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
  const client = new Client();

  return new Promise((resolve, reject) => {
    let fingerprint: string | undefined;
    let settled = false;

    const cleanup = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };

    const settleResolve = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      try {
        client.destroy();
      } catch {
        // The socket may already be closed.
      }
      resolve({ fingerprint: fingerprint as string });
    };

    const settleReject = (error: UpdaterError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      try {
        client.destroy();
      } catch {
        // The socket may already be closed.
      }
      reject(error);
    };

    const finish = (fallback: UpdaterError): void => {
      if (fingerprint !== undefined) {
        settleResolve();
        return;
      }

      settleReject(fallback);
    };

    const onError = (error: Error & { level?: string }): void => {
      finish(probeFailure(error, timeoutMs));
    };

    const onEnd = (): void => {
      finish(new UpdaterError("SSH_CONNECT_FAILED", "SSH connection ended during host key probe"));
    };

    const onClose = (): void => {
      finish(new UpdaterError("SSH_CONNECT_FAILED", "SSH connection closed during host key probe"));
    };

    const onTimeout = (): void => {
      finish(
        new UpdaterError(
          "SSH_CONNECT_FAILED",
          `SSH host key probe timed out after ${timeoutMs} ms`,
        ),
      );
    };

    const onAbort = (): void => {
      settleReject(abortedError());
    };

    if (signal !== undefined) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    client.on("error", onError);
    client.on("end", onEnd);
    client.on("close", onClose);
    client.on("timeout", onTimeout);

    client.connect({
      host: input.host,
      port: input.port,
      username: input.username,
      readyTimeout: timeoutMs,
      keepaliveInterval: KEEPALIVE_INTERVAL_MS,
      keepaliveCountMax: KEEPALIVE_COUNT_MAX,
      hostVerifier: (key: Buffer) => {
        fingerprint = fingerprintFromKey(key);
        return false;
      },
    });
  });
}

type ConnectionCredentials =
  { kind: "key"; privateKey: Buffer; passphrase?: string } | { kind: "password"; password: string };

/**
 * Resolves exactly one credential type. Password authentication never reads
 * the keys directory; key authentication never receives a password.
 */
function connectionCredentials(
  server: ServerConnectionInput,
  deps: ConnectServerDeps,
): ConnectionCredentials {
  const authMethod = server.authMethod ?? "key";

  if (authMethod === "password") {
    if (server.password === undefined || validatePasswordValue(server.password) !== null) {
      throw new UpdaterError("SSH_PASSWORD_INVALID", "SSH password is not available");
    }

    return { kind: "password", password: server.password };
  }

  if (server.keyFile === undefined || server.keyFile === null || server.keyFile.length === 0) {
    throw new UpdaterError("KEY_NOT_FOUND", "No SSH key file is configured for this server");
  }

  return {
    kind: "key",
    ...readPrivateKey(deps.keysDir, server.keyFile, deps.keyPassphrase),
  };
}

function readPrivateKey(
  keysDir: string,
  keyFile: string,
  keyPassphrase?: (keyFile: string) => string | undefined,
): { privateKey: Buffer; passphrase?: string } {
  const keyPath = resolveKeyPath(keysDir, keyFile);
  let contents: Buffer;

  try {
    contents = fs.readFileSync(keyPath);
  } catch (error) {
    throw new UpdaterError("KEY_NOT_FOUND", `SSH key "${keyFile}" could not be read`, {
      cause: error,
    });
  }

  const passphrase = keyPassphrase?.(keyFile);
  const parsed = utils.parseKey(contents, passphrase);

  if (parsed instanceof Error || !parsed.isPrivateKey()) {
    throw new UpdaterError(
      "KEY_DECRYPT_FAILED",
      `SSH key "${keyFile}" could not be decrypted; upload the key through the SSH keys page`,
      parsed instanceof Error ? { cause: parsed } : undefined,
    );
  }

  return { privateKey: contents, passphrase };
}

function connectionFailure(
  error: Error & { level?: string },
  mismatch: boolean,
  timeoutMs: number,
): UpdaterError {
  if (mismatch) {
    return new UpdaterError(
      "HOST_KEY_MISMATCH",
      "SSH host key does not match the confirmed fingerprint",
      { cause: error },
    );
  }

  if (error.level === "client-authentication") {
    return new UpdaterError("SSH_AUTH_FAILED", `SSH authentication failed: ${error.message}`, {
      cause: error,
    });
  }

  if (error.level === "client-timeout") {
    return new UpdaterError(
      "SSH_CONNECT_FAILED",
      `SSH connection timed out after ${timeoutMs} ms`,
      { cause: error },
    );
  }

  return new UpdaterError("SSH_CONNECT_FAILED", `SSH connection failed: ${error.message}`, {
    cause: error,
  });
}

function probeFailure(error: Error & { level?: string }, timeoutMs: number): UpdaterError {
  if (error.level === "client-timeout") {
    return new UpdaterError(
      "SSH_CONNECT_FAILED",
      `SSH host key probe timed out after ${timeoutMs} ms`,
      { cause: error },
    );
  }

  return new UpdaterError("SSH_CONNECT_FAILED", `SSH host key probe failed: ${error.message}`, {
    cause: error,
  });
}

function identificationFailure(error: unknown): UpdaterError {
  if (error instanceof UpdaterError) {
    return error;
  }

  return new UpdaterError("SSH_CONNECT_FAILED", "SSH identity command failed", {
    cause: error,
  });
}

function abortedError(): UpdaterError {
  return new UpdaterError("SSH_CONNECT_FAILED", "SSH connection aborted");
}

function bounded(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(Math.max(Math.floor(value), 1), MAX_CONNECT_TIMEOUT_MS);
}

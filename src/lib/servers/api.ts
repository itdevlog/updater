import { loadEnv } from "@/lib/config/env";
import { getDb, type Database } from "@/lib/db";
import { UpdaterError } from "@/lib/errors";
import { connectServer } from "@/lib/ssh/connection";
import type { ServerConnectionInput } from "@/lib/ssh/types";

export interface ServerRouteContext {
  db: Database;
  keysDir: string;
}

export interface ServerFingerprintState {
  hostKeyFingerprint: string | null;
}

/**
 * The single precondition for connecting to a stored server. A server whose
 * host/port changed or whose fingerprint was never confirmed must fail closed
 * before any SSH authentication or command is attempted.
 */
export function requireConfirmedFingerprint(server: ServerFingerprintState): string {
  const fingerprint = server.hostKeyFingerprint;

  if (fingerprint === null || fingerprint.trim().length === 0) {
    throw new UpdaterError("HOST_KEY_UNCONFIRMED", "SSH host key is not confirmed for this server");
  }

  return fingerprint;
}

export function assertServerConfirmed(
  server: ServerFingerprintState,
): asserts server is ServerFingerprintState & { hostKeyFingerprint: string } {
  requireConfirmedFingerprint(server);
}

/** Resolves the single-process DB and the configured read-only keys directory. */
export function getServerRouteContext(): ServerRouteContext {
  const env = loadEnv();

  return { db: getDb(), keysDir: env.keysDir };
}

/**
 * Re-authenticates with the explicit expected fingerprint and immediately
 * closes the session. A mismatch rejects before authentication or any command,
 * so callers can persist a server/fingerprint only after this resolves.
 */
export async function verifyServerConnection(
  server: ServerConnectionInput & { hostKeyFingerprint: string },
  keysDir: string,
): Promise<string> {
  const connection = await connectServer(server, { keysDir });

  try {
    return connection.fingerprint;
  } finally {
    connection.executor.close();
  }
}

/**
 * Converts the SQLite UNIQUE(host, port, username) violation into a safe client
 * error instead of leaking a database message through the INTERNAL path.
 */
export function rethrowConstraint(error: unknown): never {
  if (
    error instanceof Error &&
    /UNIQUE constraint failed: servers\.(host|port|username)/i.test(error.message)
  ) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      "A server with this host, port and username already exists",
    );
  }

  throw error;
}

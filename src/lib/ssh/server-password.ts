import type { ServerRow } from "@/lib/db/schema";
import { UpdaterError } from "@/lib/errors";
import { decryptPassword } from "./password-crypto";

type PasswordServer = Pick<ServerRow, "id" | "authMethod" | "passwordEncrypted">;

/**
 * Decrypts a stored server password only at the connection call site. A key
 * server has no password, and a password server without usable ciphertext fails
 * closed with a typed credential error before SSH authentication starts.
 */
export function resolveServerPassword(server: PasswordServer, secret: string): string | undefined {
  if (server.authMethod !== "password") {
    return undefined;
  }
  if (server.passwordEncrypted === null) {
    throw new UpdaterError(
      "SSH_PASSWORD_DECRYPT_FAILED",
      "No stored SSH password is available for this server",
    );
  }

  return decryptPassword(server.id, server.passwordEncrypted, secret);
}

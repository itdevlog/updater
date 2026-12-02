import type { Database } from "@/lib/db/client";
import { getSshKey } from "@/lib/db/repositories/ssh-keys";
import { decryptPassphrase } from "./key-crypto";

export type KeyPassphraseResolver = (keyFile: string) => string | undefined;

/**
 * Builds the connect-time resolver. Only metadata is read here; the stored
 * passphrase is decrypted into memory and returned to the SSH client. Manual
 * encrypted keys without a metadata row intentionally have no passphrase and
 * fail closed in the connection layer.
 */
export function createKeyPassphraseResolver(db: Database, secret: string): KeyPassphraseResolver {
  return (keyFile) => {
    const row = getSshKey(db, keyFile);

    if (row === undefined || row.passphraseEncrypted === null) {
      return undefined;
    }

    return decryptPassphrase(keyFile, row.passphraseEncrypted, secret);
  };
}

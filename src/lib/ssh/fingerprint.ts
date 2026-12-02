import { createHash } from "node:crypto";

/**
 * Returns the OpenSSH-style SHA256 fingerprint of a public host key blob:
 * `SHA256:` followed by unpadded base64.
 */
export function fingerprintFromKey(key: Buffer): string {
  const digest = createHash("sha256").update(key).digest("base64");

  return `SHA256:${digest.replace(/=+$/, "")}`;
}

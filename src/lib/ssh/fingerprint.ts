import { createHash } from "node:crypto";

/**
 * Builds an OpenSSH-style SHA256 fingerprint for a raw host key blob (the
 * public key data exchanged during the SSH handshake). The base64 digest has
 * its trailing padding removed, so the result looks like
 * `SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU`.
 */
export function fingerprintFromKey(key: Buffer): string {
  const digest = createHash("sha256").update(key).digest("base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
}

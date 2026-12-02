import { createHash, timingSafeEqual } from "node:crypto";

const PASSWORD_HASH = "sha256";

/**
 * Compares passwords in constant time. Both values are hashed first so the
 * comparison never depends on the submitted password length.
 */
export function verifyPassword(input: string, expected: string): boolean {
  const inputDigest = createHash(PASSWORD_HASH).update(input, "utf8").digest();
  const expectedDigest = createHash(PASSWORD_HASH).update(expected, "utf8").digest();

  return timingSafeEqual(inputDigest, expectedDigest);
}

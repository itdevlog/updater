import { createHash, timingSafeEqual } from "node:crypto";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Compares a submitted password with the configured one in constant time.
 *
 * Both values are hashed with SHA-256 first so the comparison always runs on
 * equally sized buffers, even when the inputs have different lengths. The
 * length check is kept as a defensive guard around `timingSafeEqual`.
 */
export function verifyPassword(input: string, expected: string): boolean {
  const inputDigest = digest(input);
  const expectedDigest = digest(expected);

  if (inputDigest.length !== expectedDigest.length) {
    return false;
  }

  return timingSafeEqual(inputDigest, expectedDigest);
}

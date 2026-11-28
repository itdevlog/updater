import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { fingerprintFromKey } from "@/lib/ssh/fingerprint";

function expectedFingerprint(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

describe("fingerprintFromKey", () => {
  it("renders OpenSSH SHA256 fingerprints over the raw key blob", () => {
    const key = Buffer.from([
      0x00, 0x00, 0x00, 0x0b, 0x73, 0x73, 0x68, 0x2d, 0x65, 0x64, 0x32, 0x35, 0x35, 0x31, 0x39,
      0x00, 0x00, 0x00, 0x20, 0xff, 0x3c, 0xa1, 0x00, 0x7e,
    ]);

    const fingerprint = fingerprintFromKey(key);

    expect(fingerprint).toBe(expectedFingerprint(key));
    expect(fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]+$/);
    expect(fingerprint.endsWith("=")).toBe(false);
    expect(fingerprint.slice("SHA256:".length)).toHaveLength(43);
  });

  it("hashes bytes rather than a textual representation", () => {
    const first = fingerprintFromKey(Buffer.from("key"));
    const second = fingerprintFromKey(Buffer.from("key\0"));
    const textOfSameBytes = fingerprintFromKey(Buffer.from("key", "utf8"));

    expect(first).toBe(textOfSameBytes);
    expect(second).not.toBe(first);
  });

  it("handles an empty key blob without padding", () => {
    const fingerprint = fingerprintFromKey(Buffer.alloc(0));

    expect(fingerprint).toBe(expectedFingerprint(Buffer.alloc(0)));
    expect(fingerprint).not.toContain("=");
  });
});

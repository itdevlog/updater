import { createHash } from "node:crypto";
import { utils } from "ssh2";
import { describe, expect, it } from "vitest";
import { fingerprintFromKey } from "@/lib/ssh/fingerprint";

describe("fingerprintFromKey", () => {
  it("formats the SHA-256 digest as SHA256:base64 without padding", () => {
    const key = Buffer.from("host key", "utf8");
    const digest = createHash("sha256").update(key).digest("base64").replace(/=+$/, "");

    expect(fingerprintFromKey(key)).toBe(`SHA256:${digest}`);
    expect(fingerprintFromKey(key)).not.toContain("=");
  });

  it("handles empty and binary key blobs deterministically", () => {
    expect(fingerprintFromKey(Buffer.alloc(0))).toBe(
      "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU",
    );
    expect(fingerprintFromKey(Buffer.from([0, 1, 254, 255]))).toBe(
      fingerprintFromKey(Buffer.from([0, 1, 254, 255])),
    );
  });

  it("matches the SSH public key blob exposed by ssh2", () => {
    const pair = utils.generateKeyPairSync("ed25519");
    const parsed = utils.parseKey(pair.private);

    if (parsed instanceof Error) {
      throw parsed;
    }

    expect(fingerprintFromKey(parsed.getPublicSSH())).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });
});

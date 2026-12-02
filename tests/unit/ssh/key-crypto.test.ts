import { describe, expect, it } from "vitest";
import { UpdaterError } from "@/lib/errors";
import { decryptPassphrase, encryptPassphrase } from "@/lib/ssh/key-crypto";

const SECRET = "s".repeat(32);
const OTHER_SECRET = "o".repeat(32);

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(UpdaterError);
    expect((error as UpdaterError).code).toBe(code);
    return;
  }

  throw new Error(`Expected action to fail with ${code}`);
}

describe("SSH key passphrase encryption", () => {
  it("round-trips a passphrase without trimming spaces", () => {
    const passphrase = "  leading and trailing  ";
    const stored = encryptPassphrase("id_ed25519", passphrase, SECRET);

    expect(decryptPassphrase("id_ed25519", stored, SECRET)).toBe(passphrase);
  });

  it("stores the documented v1 format with a random IV", () => {
    const first = encryptPassphrase("id_ed25519", "secret", SECRET);
    const second = encryptPassphrase("id_ed25519", "secret", SECRET);
    const parts = first.split(":");

    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");
    expect(Buffer.from(parts[1]!, "base64")).toHaveLength(12);
    expect(Buffer.from(parts[2]!, "base64")).toHaveLength(16);
    expect(parts[3]!.length).toBeGreaterThan(0);
    expect(first).not.toBe(second);
    expect(first).not.toContain("secret");
  });

  it("pins the HKDF salt/info and stored format with a known answer", () => {
    const secret = "k".repeat(32);
    const stored = "v1:AAECAwQFBgcICQoL:eyfEbLoVxRb744tSDWwpNQ==:3K44dvt4muyE6mqzo3zBuQ==";

    expect(decryptPassphrase("known-key", stored, secret)).toBe("known passphrase");
  });

  it("fails with KEY_DECRYPT_FAILED for a different secret", () => {
    const stored = encryptPassphrase("id_ed25519", "secret", SECRET);

    expectCode(() => decryptPassphrase("id_ed25519", stored, OTHER_SECRET), "KEY_DECRYPT_FAILED");
  });

  it("binds the ciphertext to the key name through AAD", () => {
    const stored = encryptPassphrase("id_ed25519", "secret", SECRET);

    expectCode(() => decryptPassphrase("id_rsa", stored, SECRET), "KEY_DECRYPT_FAILED");
  });

  it("rejects tampered ciphertext, tag and IV bytes", () => {
    const stored = encryptPassphrase("id_ed25519", "secret", SECRET);
    const [version, iv, tag, ciphertext] = stored.split(":");

    const flip = (value: string): string => {
      const bytes = Buffer.from(value, "base64");
      bytes[0] = bytes[0]! ^ 0xff;
      return bytes.toString("base64");
    };

    for (const tampered of [
      [version, flip(iv!), tag, ciphertext].join(":"),
      [version, iv, flip(tag!), ciphertext].join(":"),
      [version, iv, tag, flip(ciphertext!)].join(":"),
    ]) {
      expectCode(() => decryptPassphrase("id_ed25519", tampered, SECRET), "KEY_DECRYPT_FAILED");
    }
  });

  it("rejects malformed and unsupported values without leaking details", () => {
    for (const stored of [
      "",
      "v1:only",
      "v2:aaaa:bbbb:cccc",
      "v1:not-base64:tag:ciphertext",
      "v1:::",
    ]) {
      expectCode(() => decryptPassphrase("id_ed25519", stored, SECRET), "KEY_DECRYPT_FAILED");
    }
  });
});

import { describe, expect, it } from "vitest";
import { decryptPassphrase, encryptPassphrase } from "@/lib/ssh/key-crypto";
import {
  decryptPassword,
  encryptPassword,
  MAX_SSH_PASSWORD_BYTES,
  validatePasswordValue,
} from "@/lib/ssh/password-crypto";

const SECRET = "k".repeat(32);
const SERVER_ID = "server-abcdefghijklmno";

describe("SSH password encryption", () => {
  it("round-trips a password with spaces, punctuation and Unicode without trimming", () => {
    const password = "  p@ss word: 你好/ключ!  ";

    const stored = encryptPassword(SERVER_ID, password, SECRET);

    expect(stored).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]*$/);
    expect(decryptPassword(SERVER_ID, stored, SECRET)).toBe(password);
  });

  it("uses a fresh random IV for every encryption", () => {
    const first = encryptPassword(SERVER_ID, "same-password", SECRET);
    const second = encryptPassword(SERVER_ID, "same-password", SECRET);

    expect(first).not.toBe(second);
    expect(first.split(":")[1]).not.toBe(second.split(":")[1]);
    expect(decryptPassword(SERVER_ID, first, SECRET)).toBe("same-password");
    expect(decryptPassword(SERVER_ID, second, SECRET)).toBe("same-password");
  });

  it("binds the ciphertext to the server id", () => {
    const stored = encryptPassword("server-one", "secret", SECRET);

    expect(() => decryptPassword("server-two", stored, SECRET)).toThrow(
      expect.objectContaining({ code: "SSH_PASSWORD_DECRYPT_FAILED" }),
    );
  });

  it("uses a separate HKDF domain from key passphrases", () => {
    const passwordValue = encryptPassword(SERVER_ID, "secret", SECRET);
    const passphraseValue = encryptPassphrase(SERVER_ID, "secret", SECRET);

    expect(() => decryptPassphrase(SERVER_ID, passwordValue, SECRET)).toThrow(
      expect.objectContaining({ code: "KEY_DECRYPT_FAILED" }),
    );
    expect(() => decryptPassword(SERVER_ID, passphraseValue, SECRET)).toThrow(
      expect.objectContaining({ code: "SSH_PASSWORD_DECRYPT_FAILED" }),
    );
  });

  it("rejects a different encryption secret", () => {
    const stored = encryptPassword(SERVER_ID, "secret", SECRET);

    expect(() => decryptPassword(SERVER_ID, stored, "x".repeat(32))).toThrow(
      expect.objectContaining({ code: "SSH_PASSWORD_DECRYPT_FAILED" }),
    );
  });

  it("rejects tampered ciphertext and tags", () => {
    const stored = encryptPassword(SERVER_ID, "secret-password", SECRET);
    const parts = stored.split(":");
    const ciphertext = Buffer.from(parts[3] ?? "", "base64");
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    parts[3] = ciphertext.toString("base64");

    expect(() => decryptPassword(SERVER_ID, parts.join(":"), SECRET)).toThrow(
      expect.objectContaining({ code: "SSH_PASSWORD_DECRYPT_FAILED" }),
    );

    const tagParts = stored.split(":");
    const tag = Buffer.from(tagParts[2] ?? "", "base64");
    tag[0] = (tag[0] ?? 0) ^ 1;
    tagParts[2] = tag.toString("base64");

    expect(() => decryptPassword(SERVER_ID, tagParts.join(":"), SECRET)).toThrow(
      expect.objectContaining({ code: "SSH_PASSWORD_DECRYPT_FAILED" }),
    );
  });

  it("rejects malformed stored values without echoing them", () => {
    for (const stored of ["", "v1", "v1:a:b", "v2:a:b:c", "v1:!!!:b:c", "v1:a:b:c"]) {
      try {
        decryptPassword(SERVER_ID, stored, SECRET);
        throw new Error("expected decryption to fail");
      } catch (error) {
        expect(error).toMatchObject({ code: "SSH_PASSWORD_DECRYPT_FAILED" });
        if (stored.length > 0) {
          expect(String(error)).not.toContain(stored);
        }
      }
    }
  });

  it("never stores the plaintext password", () => {
    const password = "unique-plaintext-value-123";
    const stored = encryptPassword(SERVER_ID, password, SECRET);

    expect(stored).not.toContain(password);
    expect(Buffer.from(stored, "utf8").toString("utf8")).not.toContain(password);
  });

  it("accepts exactly 1024 UTF-8 bytes and rejects one byte more", () => {
    const exact = "a".repeat(MAX_SSH_PASSWORD_BYTES);
    const tooLong = `${exact}b`;

    expect(validatePasswordValue(exact)).toBeNull();
    expect(validatePasswordValue(tooLong)).toBe("too_long");
    expect(validatePasswordValue("")).toBe("empty");
    expect(validatePasswordValue("nul\0inside")).toBe("nul");
    expect(validatePasswordValue(" spaces and : punctuation ")).toBeNull();
  });
});

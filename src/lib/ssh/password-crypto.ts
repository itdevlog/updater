import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { UpdaterError } from "@/lib/errors";

const FORMAT_VERSION = "v1";
const HKDF_SALT = "updater-ssh-keys-v1";
const HKDF_INFO = "ssh-password-encryption";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const MAX_SSH_PASSWORD_BYTES = 1024;

export type PasswordValidationError = "empty" | "nul" | "too_long";

/**
 * Password policy shared by the API and the browser form. Passing a password
 * with leading/trailing spaces is intentional; whitespace can be significant.
 */
export function validatePasswordValue(value: string): PasswordValidationError | null {
  if (value.length === 0) {
    return "empty";
  }
  if (value.includes("\0")) {
    return "nul";
  }
  if (new TextEncoder().encode(value).byteLength > MAX_SSH_PASSWORD_BYTES) {
    return "too_long";
  }

  return null;
}

/**
 * Derives a key domain-separated from SSH key passphrases. Both use the same
 * configured encryption secret, but different HKDF info prevents a ciphertext
 * from being interpreted as the other credential type.
 */
function deriveKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, HKDF_INFO, KEY_BYTES));
}

/**
 * Encrypts a stored server password with AES-256-GCM. The server id is the AAD,
 * so moving a ciphertext to another server makes decryption fail.
 */
export function encryptPassword(serverId: string, password: string, secret: string): string {
  const validation = validatePasswordValue(password);

  if (validation !== null) {
    throw new UpdaterError("SSH_PASSWORD_INVALID", "SSH password is not valid");
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(serverId, "utf8"));

  const ciphertext = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    FORMAT_VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/** Decrypts one password in memory. Any format/auth failure is opaque. */
export function decryptPassword(serverId: string, stored: string, secret: string): string {
  const parts = stored.split(":");

  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw decryptFailed();
  }

  const iv = decode(parts[1]);
  const tag = decode(parts[2]);
  const ciphertext = decode(parts[3]);

  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw decryptFailed();
  }

  try {
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret), iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(serverId, "utf8"));
    decipher.setAuthTag(tag);

    const password = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      "utf8",
    );
    const validation = validatePasswordValue(password);

    if (validation !== null) {
      throw decryptFailed();
    }

    return password;
  } catch (error) {
    if (error instanceof UpdaterError) {
      throw error;
    }

    throw decryptFailed();
  }
}

function decode(value: string | undefined): Buffer {
  if (value === undefined || value.length === 0) {
    throw decryptFailed();
  }

  const buffer = Buffer.from(value, "base64");

  if (buffer.toString("base64") !== value) {
    throw decryptFailed();
  }

  return buffer;
}

function decryptFailed(): UpdaterError {
  return new UpdaterError(
    "SSH_PASSWORD_DECRYPT_FAILED",
    "Stored SSH password could not be decrypted",
  );
}

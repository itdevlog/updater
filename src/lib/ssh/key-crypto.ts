import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { UpdaterError } from "@/lib/errors";

const FORMAT_VERSION = "v1";
const HKDF_SALT = "updater-ssh-keys-v1";
const HKDF_INFO = "passphrase-encryption";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Derives the AES-256-GCM key exactly as specified by the SSH key design.
 * HKDF is deterministic, so the same configured secret is required to decrypt
 * previously stored passphrases.
 */
function deriveKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, HKDF_INFO, KEY_BYTES));
}

/**
 * Encrypts a passphrase with AES-256-GCM. The key file name is authenticated as
 * AAD, so moving a ciphertext to another key name makes decryption fail.
 * The returned value is the only representation that may be persisted.
 */
export function encryptPassphrase(name: string, passphrase: string, secret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(name, "utf8"));

  const ciphertext = Buffer.concat([cipher.update(passphrase, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    FORMAT_VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/** Decrypts a stored passphrase in memory. Any format or auth failure is opaque. */
export function decryptPassphrase(name: string, stored: string, secret: string): string {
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
    decipher.setAAD(Buffer.from(name, "utf8"));
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw decryptFailed();
  }
}

function decode(value: string | undefined): Buffer {
  if (value === undefined || value.length === 0) {
    throw decryptFailed();
  }

  const buffer = Buffer.from(value, "base64");

  // Buffer.from silently ignores invalid base64; a round-trip rejects values
  // that were not produced by the base64 encoder.
  if (buffer.toString("base64") !== value) {
    throw decryptFailed();
  }

  return buffer;
}

function decryptFailed(): UpdaterError {
  return new UpdaterError("KEY_DECRYPT_FAILED", "Stored SSH key passphrase could not be decrypted");
}

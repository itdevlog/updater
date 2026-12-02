import fs from "node:fs";
import path from "node:path";
import { utils } from "ssh2";
import type { ParsedKey } from "ssh2";
import type { Database } from "@/lib/db/client";
import {
  createSshKey,
  deleteSshKey,
  getSshKey,
  isKeyFileInUse,
  listSshKeys,
} from "@/lib/db/repositories/ssh-keys";
import { UpdaterError } from "@/lib/errors";
import { MAX_PRIVATE_KEY_BYTES } from "@/lib/keys/limits";
import type { KeyMetadataDto } from "@/lib/keys/types";
import { keyFileSchema } from "@/lib/validation/server";
import { encryptPassphrase } from "./key-crypto";
import { withKeyLock } from "./key-lock";
import { listKeyFiles } from "./keys";

export type KeyMetadata = KeyMetadataDto;

export interface UploadKeyInput {
  name: string;
  privateKey: string;
  passphrase?: string;
}

interface ParsedPrivateKey {
  keyType: string;
}

/**
 * Validates, writes and records a private key. The file is created exclusively
 * with mode 0600 and rolled back if the metadata insert fails. Neither key
 * material nor the passphrase is ever returned or logged.
 */
export function uploadKey(
  db: Database,
  keysDir: string,
  secret: string,
  input: UploadKeyInput,
): KeyMetadata {
  const name = normalizeKeyName(input.name);
  if (Buffer.byteLength(input.privateKey, "utf8") > MAX_PRIVATE_KEY_BYTES) {
    throw new UpdaterError("KEY_INVALID", "SSH private key exceeds the 64 KiB limit");
  }

  const root = resolveRoot(keysDir);
  const filename = path.join(root, name);
  const passphrase = input.passphrase === "" ? undefined : input.passphrase;
  const parsed = validatePrivateKey(input.privateKey, passphrase);

  if (entryExists(filename)) {
    throw keyExists(name);
  }
  // A hidden orphan row has no file, so the UI cannot delete it. Re-uploading
  // the missing file deterministically replaces that metadata instead of
  // surfacing a raw SQLite primary-key error.
  if (getSshKey(db, name) !== undefined) {
    deleteSshKey(db, name);
  }

  const passphraseEncrypted =
    passphrase === undefined ? null : encryptPassphrase(name, passphrase, secret);

  writeExclusive(filename, input.privateKey, name);

  let stats: fs.Stats;
  try {
    stats = fs.statSync(filename);
  } catch (error) {
    removeFile(filename);
    throw new UpdaterError("INTERNAL", "SSH key file could not be inspected", { cause: error });
  }

  try {
    createSshKey(db, {
      name,
      keyType: parsed.keyType,
      passphraseEncrypted,
    });
  } catch (error) {
    removeFile(filename);
    throw error;
  }

  return {
    name,
    keyType: parsed.keyType,
    size: stats.size,
    modifiedAt: stats.mtimeMs,
    hasPassphrase: passphrase !== undefined,
  };
}

/**
 * Merges regular files in KEYS_DIR with metadata rows. Rows without a file are
 * hidden; files without a row are shown with best-effort type detection and no
 * passphrase. File contents never leave this function.
 */
export function listKeys(db: Database, keysDir: string): KeyMetadata[] {
  const root = resolveRoot(keysDir);
  const rows = new Map(listSshKeys(db).map((row) => [row.name, row]));
  const entries: KeyMetadata[] = [];

  for (const file of listKeyFiles(keysDir)) {
    const parsedName = keyFileSchema.safeParse(file.name);
    if (!parsedName.success || parsedName.data !== file.name) {
      continue;
    }

    const filename = path.join(root, parsedName.data);
    let stats: fs.Stats;

    try {
      stats = fs.statSync(filename);
    } catch {
      continue;
    }

    const row = rows.get(parsedName.data);

    entries.push({
      name: parsedName.data,
      keyType: row?.keyType ?? inspectKeyType(filename, stats.size),
      size: stats.size,
      modifiedAt: stats.mtimeMs,
      hasPassphrase: row !== undefined && row.passphraseEncrypted !== null,
    });
  }

  return entries;
}

/** Refuses to delete a key referenced by any server, then removes row and file. */
export async function deleteKey(db: Database, keysDir: string, name: string): Promise<void> {
  const normalized = normalizeKeyName(name);

  await withKeyLock(normalized, () => {
    // Re-check only after acquiring the same lock held across server create and
    // confirm, closing the check-then-delete race with authentication.
    if (isKeyFileInUse(db, normalized)) {
      throw new UpdaterError("KEY_IN_USE", `SSH key "${normalized}" is used by a server`);
    }

    const root = resolveRootForDelete(keysDir);
    deleteSshKey(db, normalized);

    try {
      fs.unlinkSync(path.join(/*turbopackIgnore: true*/ root, normalized));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw new UpdaterError("INTERNAL", "SSH key file could not be deleted", { cause: error });
    }
  });
}

function normalizeKeyName(value: string): string {
  const parsed = keyFileSchema.safeParse(value);

  if (!parsed.success) {
    throw new UpdaterError("KEY_INVALID", "Invalid SSH key file name");
  }

  return parsed.data;
}

function validatePrivateKey(privateKey: string, passphrase: string | undefined): ParsedPrivateKey {
  const plain = parseKey(privateKey);

  if (plain instanceof Error) {
    if (!isEncryptedError(plain) || passphrase === undefined) {
      throw invalidKey();
    }

    const decrypted = parseKey(privateKey, passphrase);
    if (decrypted instanceof Error || !decrypted.isPrivateKey()) {
      throw invalidKey();
    }

    return { keyType: normalizeKeyType(decrypted.type) };
  }

  if (!plain.isPrivateKey()) {
    throw invalidKey();
  }
  if (passphrase !== undefined) {
    throw new UpdaterError(
      "KEY_INVALID",
      "A passphrase was supplied for an unencrypted private key",
    );
  }

  return { keyType: normalizeKeyType(plain.type) };
}

function inspectKeyType(filename: string, size: number): string | null {
  if (size > MAX_PRIVATE_KEY_BYTES) {
    return null;
  }

  try {
    const parsed = parseKey(fs.readFileSync(filename));
    return parsed instanceof Error || !parsed.isPrivateKey() ? null : normalizeKeyType(parsed.type);
  } catch {
    return null;
  }
}

function parseKey(privateKey: string | Buffer, passphrase?: string): ParsedKey | Error {
  return utils.parseKey(privateKey, passphrase);
}

function isEncryptedError(error: Error): boolean {
  return /encrypted/i.test(error.message) && /passphrase/i.test(error.message);
}

function normalizeKeyType(type: string): string {
  if (type.includes("ed25519")) {
    return "ed25519";
  }
  if (type.includes("rsa")) {
    return "rsa";
  }
  if (type.startsWith("ecdsa")) {
    return "ecdsa";
  }

  return type.replace(/^ssh-/, "");
}

function writeExclusive(filename: string, contents: string, name: string): void {
  let fd: number;

  try {
    fd = fs.openSync(filename, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw keyExists(name);
    }
    throw new UpdaterError("INTERNAL", "SSH key file could not be created", { cause: error });
  }

  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, contents, { encoding: "utf8" });
    fs.fsyncSync(fd);
  } catch (error) {
    removeFile(filename);
    throw new UpdaterError("INTERNAL", "SSH key file could not be written", { cause: error });
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // The descriptor may already be closed after a failed write path.
    }
  }
}

function entryExists(filename: string): boolean {
  try {
    fs.lstatSync(filename);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

function removeFile(filename: string): void {
  try {
    fs.unlinkSync(filename);
  } catch {
    // Best effort: preserve the original failure.
  }
}

function resolveRoot(keysDir: string): string {
  let root: string;

  try {
    root = fs.realpathSync(keysDir);
  } catch {
    throw new UpdaterError("KEY_NOT_FOUND", `SSH keys directory "${keysDir}" is not available`);
  }

  if (!fs.statSync(root).isDirectory()) {
    throw new UpdaterError("KEY_NOT_FOUND", `SSH keys directory "${keysDir}" is not available`);
  }

  return root;
}

/**
 * Deletion must not silently succeed when the keys directory itself is
 * unreadable or missing. A missing file inside a valid directory is still a
 * successful delete, but an unresolvable root is an internal failure before any
 * metadata is removed.
 */
function resolveRootForDelete(keysDir: string): string {
  try {
    return resolveRoot(keysDir);
  } catch (error) {
    throw new UpdaterError("INTERNAL", `SSH keys directory "${keysDir}" is not available`, {
      cause: error,
    });
  }
}

function keyExists(name: string): UpdaterError {
  return new UpdaterError("KEY_EXISTS", `SSH key "${name}" already exists`);
}

function invalidKey(): UpdaterError {
  return new UpdaterError(
    "KEY_INVALID",
    "The private key is invalid or its passphrase does not match",
  );
}

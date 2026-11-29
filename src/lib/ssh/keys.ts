import fs from "node:fs";
import path from "node:path";

import { UpdaterError } from "@/lib/errors";

import type { KeyFile } from "./types";

function keyNotFound(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("KEY_NOT_FOUND", `KEY_NOT_FOUND: ${message}`, { cause });
}

function keyPermissions(message: string): UpdaterError {
  return new UpdaterError("KEY_PERMISSIONS", `KEY_PERMISSIONS: ${message}`);
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function realKeysDir(keysDir: string): string {
  let resolved: string;
  try {
    resolved = fs.realpathSync(keysDir);
  } catch (error) {
    throw keyNotFound(`keys directory "${keysDir}" is not accessible`, error);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (error) {
    throw keyNotFound(`keys directory "${keysDir}" is not accessible`, error);
  }
  if (!stat.isDirectory()) {
    throw keyNotFound(`keys directory "${keysDir}" is not a directory`);
  }

  return resolved;
}

/**
 * Resolves a key filename from the database to a path inside `keysDir`.
 *
 * The name must be a bare filename (no separators), must resolve through
 * symlinks to a regular file inside the real `KEYS_DIR`, and must not grant
 * any group/other permissions. Owner read access is required.
 */
export function resolveKeyPath(keysDir: string, keyFile: string): string {
  if (
    typeof keyFile !== "string" ||
    keyFile.length === 0 ||
    keyFile.includes("\0") ||
    keyFile === "." ||
    keyFile === ".." ||
    path.basename(keyFile) !== keyFile
  ) {
    throw keyNotFound(`invalid key file name "${keyFile}"`);
  }

  const dir = realKeysDir(keysDir);
  const candidate = path.resolve(dir, keyFile);

  let realFile: string;
  try {
    realFile = fs.realpathSync(candidate);
  } catch (error) {
    throw keyNotFound(`key file "${keyFile}" does not exist`, error);
  }

  if (!isInside(dir, realFile)) {
    throw keyNotFound(`key file "${keyFile}" resolves outside the keys directory`);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realFile);
  } catch (error) {
    throw keyNotFound(`key file "${keyFile}" is not accessible`, error);
  }
  if (!stat.isFile()) {
    throw keyNotFound(`key file "${keyFile}" is not a regular file`);
  }

  const permissions = stat.mode & 0o777;
  if ((permissions & 0o077) !== 0) {
    throw keyPermissions(
      `key file "${keyFile}" must not be accessible by group or others (mode ${permissions.toString(8)})`,
    );
  }
  if ((permissions & 0o400) === 0) {
    throw keyPermissions(`key file "${keyFile}" must be readable by its owner`);
  }

  return realFile;
}

/**
 * Lists usable regular files in `KEYS_DIR` sorted by name. A missing directory
 * yields an empty list so the keys API can render before the mount exists.
 */
export function listKeyFiles(keysDir: string): KeyFile[] {
  let dir: string;
  try {
    dir = fs.realpathSync(keysDir);
  } catch (error) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      return [];
    }
    throw keyNotFound(`keys directory "${keysDir}" is not accessible`, error);
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      return [];
    }
    throw keyNotFound(`keys directory "${keysDir}" is not readable`, error);
  }

  const files: KeyFile[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    let realFile: string;
    try {
      realFile = fs.realpathSync(fullPath);
    } catch {
      continue;
    }
    if (!isInside(dir, realFile)) {
      continue;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(realFile);
    } catch {
      continue;
    }
    if (!stat.isFile()) {
      continue;
    }

    files.push({
      name: entry.name,
      size: stat.size,
      modifiedAt: stat.mtimeMs,
    });
  }

  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

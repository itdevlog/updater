import fs from "node:fs";
import path from "node:path";
import { UpdaterError } from "@/lib/errors";
import type { KeyFile } from "./types";

const UNSAFE_MODE_MASK = 0o077;
const OWNER_READ_MODE = 0o400;

/**
 * Resolves a key name to a real path inside `keysDir`. Traversal, symlink
 * escapes, missing paths and non-regular files are rejected with
 * `KEY_NOT_FOUND`; group/other permissions or a missing owner read bit are
 * rejected with `KEY_PERMISSIONS`.
 */
export function resolveKeyPath(keysDir: string, keyFile: string): string {
  if (keyFile.length === 0 || keyFile.includes("\0")) {
    throw keyNotFound(keyFile);
  }

  const root = resolveRoot(keysDir);
  const candidate = realpathOrNotFound(path.resolve(root, keyFile), keyFile);

  if (candidate === root || !candidate.startsWith(`${root}${path.sep}`)) {
    throw keyNotFound(keyFile);
  }

  const stats = statOrNotFound(candidate, keyFile);

  if (!stats.isFile()) {
    throw keyNotFound(keyFile);
  }

  const mode = stats.mode & 0o777;

  if ((mode & UNSAFE_MODE_MASK) !== 0 || (mode & OWNER_READ_MODE) === 0) {
    throw new UpdaterError(
      "KEY_PERMISSIONS",
      `SSH key "${keyFile}" must be readable by the owner only (mode 0600)`,
    );
  }

  return candidate;
}

/** Lists regular files that really live inside `keysDir`, sorted by name. */
export function listKeyFiles(keysDir: string): KeyFile[] {
  const root = resolveRoot(keysDir);
  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    throw new UpdaterError("KEY_NOT_FOUND", `SSH keys directory "${keysDir}" could not be read`);
  }

  const names: string[] = [];

  for (const entry of entries) {
    const candidate = path.join(root, entry.name);
    let realPath: string;

    try {
      realPath = fs.realpathSync(candidate);
    } catch {
      continue;
    }

    if (!realPath.startsWith(`${root}${path.sep}`)) {
      continue;
    }

    try {
      if (!fs.statSync(realPath).isFile()) {
        continue;
      }
    } catch {
      continue;
    }

    names.push(entry.name);
  }

  return names.sort().map((name) => ({ name }));
}

function resolveRoot(keysDir: string): string {
  try {
    const root = fs.realpathSync(keysDir);

    if (!fs.statSync(root).isDirectory()) {
      throw new Error("not a directory");
    }

    return root;
  } catch {
    throw new UpdaterError("KEY_NOT_FOUND", `SSH keys directory "${keysDir}" is not available`);
  }
}

function realpathOrNotFound(candidate: string, keyFile: string): string {
  try {
    return fs.realpathSync(candidate);
  } catch {
    throw keyNotFound(keyFile);
  }
}

function statOrNotFound(candidate: string, keyFile: string): fs.Stats {
  try {
    return fs.statSync(candidate);
  } catch {
    throw keyNotFound(keyFile);
  }
}

function keyNotFound(keyFile: string): UpdaterError {
  return new UpdaterError(
    "KEY_NOT_FOUND",
    `SSH key "${keyFile}" was not found in the keys directory`,
  );
}

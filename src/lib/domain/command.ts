import path from "node:path";

import { UpdaterError } from "@/lib/errors";

/**
 * Validates a path that will be embedded into a remote shell command. Remote
 * paths must be absolute, contain no NUL bytes and must already be normalized:
 * allowing `..` segments (or other non-normalized forms) would make it possible
 * to escape the intended directory.
 */
export function assertSafeAbsolutePath(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim().length === 0) {
    throw new UpdaterError("CONFIG_INVALID", `${field} must be a non-empty absolute path`);
  }
  if (value.includes("\0")) {
    throw new UpdaterError("CONFIG_INVALID", `${field} must not contain NUL bytes`);
  }
  if (!path.isAbsolute(value)) {
    throw new UpdaterError("CONFIG_INVALID", `${field} must be an absolute path`);
  }
  if (value.split("/").includes("..")) {
    throw new UpdaterError("CONFIG_INVALID", `${field} must not contain ".." segments`);
  }
  if (path.normalize(value) !== value) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `${field} must be a normalized absolute path (got "${value}")`,
    );
  }

  return value;
}

/**
 * Quotes a value as a single POSIX shell word. Single quotes protect every
 * character except `'`, which is emitted as `'\''`.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

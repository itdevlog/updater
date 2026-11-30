import path from "node:path";
import { UpdaterError } from "@/lib/errors";

/**
 * Quotes a value as a single POSIX shell word. Every metacharacter, including
 * single quotes, stays inside the resulting literal.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Accepts only an absolute, already-normalized path without NUL bytes. This
 * prevents path traversal and keeps values safe for shell-quoted commands.
 */
export function assertSafeAbsolutePath(value: string, field: string): string {
  if (value.length === 0) {
    throw invalidPath(field, "must not be empty");
  }
  if (value.includes("\0")) {
    throw invalidPath(field, "must not contain NUL bytes");
  }
  if (!path.isAbsolute(value)) {
    throw invalidPath(field, "must be an absolute path");
  }
  if (path.normalize(value) !== value || value.split("/").includes("..")) {
    throw invalidPath(field, "must be a normalized path without '..' segments");
  }

  return value;
}

function invalidPath(field: string, reason: string): UpdaterError {
  return new UpdaterError("CONFIG_INVALID", `Invalid ${field}: ${reason}`);
}

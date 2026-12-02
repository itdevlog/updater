import path from "node:path";
import { UpdaterError } from "@/lib/errors";

export { shellQuote } from "./shell-quote";

/**
 * Builds a command that is safe on both root-only and sudo-capable hosts
 * without knowing the remote user at plan time. Root executes directly; every
 * other user uses non-interactive sudo. The resulting string is deterministic,
 * so preview and apply hashes stay identical.
 */
export function privilegedCommand(command: string): string {
  return `if [ "$(id -u)" -eq 0 ]; then ${command}; else sudo -n ${command}; fi`;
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

import path from "node:path";
import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { SystemdConfig } from "@/lib/domain/service-config";

const TORRSERVER_DIRECTORY = "/opt/torrserver";
const TORRSERVER_BINARY_PREFIX = "TorrServer-";
const TORRSERVER_INSTALLER =
  "https://raw.githubusercontent.com/YouROK/TorrServer/master/installTorrServerLinux.sh";

/** Official releases API; the first MatriX tag is the current stable version. */
export const TORRSERVER_LATEST_VERSION_COMMAND =
  'curl -fsSL --max-time 30 \'https://api.github.com/repos/YouROK/TorrServer/releases?per_page=100\' | grep -oE \'"tag_name":[[:space:]]*"MatriX\\.[^"]+"\' | head -n1 | sed -E \'s/.*"([^"]+)".*/\\1/\'';

export interface TorrServerUnit {
  unit: string;
  execStart: string | null;
  user: string | null;
}

/**
 * Builds the preset only for the official installer layout. The unit name alone
 * is not enough: the executable must parse to a safe absolute
 * `/opt/torrserver/TorrServer-*` path. Without that path there is no reliable
 * version command, so the preset is skipped rather than guessed.
 */
export function torrServerConfig(unit: TorrServerUnit): SystemdConfig | null {
  const executable = officialExecutable(unit.execStart);
  if (executable === null) {
    return null;
  }

  return {
    unit: unit.unit,
    repoPath: null,
    updateCommand: torrServerUpdateCommand(isRootUser(unit.user)),
    versionCommand: torrServerVersionCommand(executable),
    latestVersionCommand: TORRSERVER_LATEST_VERSION_COMMAND,
  };
}

export function torrServerVersionCommand(executable: string): string {
  return `${shellQuote(executable)} --version | awk '{print $2}'`;
}

/**
 * The official unit has no WorkingDirectory, but its ExecStart path is enough
 * to keep a genuine TorrServer candidate and give it the official directory.
 */
export function torrServerWorkingDirectory(execStart: string | null): string | null {
  const executable = officialExecutable(execStart);
  return executable === null ? null : path.posix.dirname(executable);
}

/**
 * The installer is downloaded to a private temporary file and the complete
 * compound command runs under one `bash -c`, so the existing systemd privilege
 * wrapper can elevate the whole script with a single `sudo -n`. No global umask
 * is set: mktemp already creates the installer file as 0600, while downloaded
 * binaries keep the installer's intended modes and non-root ownership.
 */
export function torrServerUpdateCommand(isRoot: boolean): string {
  const script = [
    "set -eu",
    'tmp=$(mktemp "${TMPDIR:-/tmp}/torrserver-install.XXXXXX")',
    "trap 'rm -f \"$tmp\"' EXIT HUP INT TERM",
    `curl -fsSL --max-time 60 ${shellQuote(TORRSERVER_INSTALLER)} -o "$tmp"`,
    `bash "$tmp" --update --silent${isRoot ? " --root" : ""}`,
  ].join("; ");

  return `bash -c ${shellQuote(script)}`;
}

function officialExecutable(value: string | null): string | null {
  const executable = safeExecutable(value);
  if (executable === null) {
    return null;
  }

  const official =
    path.posix.dirname(executable) === TORRSERVER_DIRECTORY &&
    path.posix.basename(executable).startsWith(TORRSERVER_BINARY_PREFIX);

  return official ? executable : null;
}

function safeExecutable(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  try {
    return assertSafeAbsolutePath(trimmed, "ExecStart");
  } catch {
    return null;
  }
}

function isRootUser(value: string | null): boolean {
  const user = value?.trim() ?? "";
  return user.length === 0 || user === "root" || user === "0";
}

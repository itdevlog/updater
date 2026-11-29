import { errorCodeOf, type ErrorCode } from "@/lib/errors";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecContext,
  type ExecResult,
} from "@/lib/ssh/types";

/** One classified apt failure, kept separate from thrown transport errors. */
export interface AptFailure {
  code: ErrorCode;
  message: string;
}

const LOCK_PATTERN =
  /(could not get lock|unable to (?:acquire|lock)|is locked|dpkg frontend lock|frontend lock|another process)/i;

const SUDO_PATTERN = /sudo:\s+(?:a password is required|a terminal is required|no tty present)/i;

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function failureDetail(result: ExecResult): string {
  const detail = firstLine(result.stderr) || firstLine(result.stdout);
  return detail === "" ? "" : `: ${detail}`;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Prefixes apt commands with `sudo -n` unless the SSH user is root. */
export function aptCommandPrefix(isRoot: boolean): string {
  return isRoot ? "" : "sudo -n ";
}

export function buildAptUpdateCommand(isRoot = false): string {
  return `${aptCommandPrefix(isRoot)}env LC_ALL=C apt-get update`;
}

export function buildAptSimulationCommand(isRoot = false): string {
  return `${aptCommandPrefix(isRoot)}env LC_ALL=C apt-get -s upgrade`;
}

/**
 * The exact mutating command from the design: no dist-upgrade, no autoremove
 * and no reboot. Conflicting config files keep the currently installed version.
 */
export function buildAptUpgradeCommand(isRoot = false): string {
  return (
    `${aptCommandPrefix(isRoot)}env DEBIAN_FRONTEND=noninteractive LC_ALL=C ` +
    "apt-get -y " +
    "-o Dpkg::Options::=--force-confdef " +
    "-o Dpkg::Options::=--force-confold " +
    "upgrade"
  );
}

export const APT_REBOOT_PROBE_COMMAND = "test -f /var/run/reboot-required";

/**
 * Runs one apt command with the caller's per-command timeout, output cap and
 * abort signal. Commands are passed through exactly as built.
 */
export function runAptCommand(ctx: ExecContext, command: string): Promise<ExecResult> {
  return ctx.executor.exec(command, {
    timeoutMs: ctx.timeoutMs > 0 ? ctx.timeoutMs : DEFAULT_EXEC_TIMEOUT_MS,
    maxBytes: DEFAULT_MAX_OUTPUT_BYTES,
    signal: ctx.signal,
  });
}

/**
 * Verifies passwordless sudo with `sudo -n true`. Root hosts skip the probe.
 * A nonzero probe is an apt-level failure, not a thrown error, so jobs can
 * record `SUDO_REQUIRED` and keep their timestamps consistent.
 */
export async function sudoFailure(ctx: ExecContext): Promise<AptFailure | null> {
  if (ctx.isRoot) {
    return null;
  }

  const result = await runAptCommand(ctx, "sudo -n true");
  if (result.code === 0) {
    return null;
  }

  return {
    code: "SUDO_REQUIRED",
    message: `sudo check failed with exit code ${result.code}${failureDetail(result)}`,
  };
}

/** Maps a failed apt command to the documented error codes. */
export function classifyAptFailure(result: ExecResult, label: string): AptFailure {
  const text = `${result.stderr}\n${result.stdout}`;

  let code: ErrorCode = "APT_FAILED";
  if (LOCK_PATTERN.test(text)) {
    code = "APT_LOCKED";
  } else if (SUDO_PATTERN.test(text)) {
    code = "SUDO_REQUIRED";
  }

  return {
    code,
    message: `${label} failed with exit code ${result.code}${failureDetail(result)}`,
  };
}

/**
 * Converts a thrown non-abort error to an apt failure. Cancellation is
 * rethrown so the worker can report it as cancelled rather than failed.
 */
export function thrownAptFailure(ctx: ExecContext, error: unknown): AptFailure {
  if (ctx.signal.aborted) {
    throw error;
  }
  return {
    code: errorCodeOf(error),
    message: errorText(error),
  };
}

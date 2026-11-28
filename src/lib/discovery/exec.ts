import { DEFAULT_EXEC_TIMEOUT_MS, DEFAULT_MAX_OUTPUT_BYTES } from "@/lib/ssh/types";
import type { ExecContext, ExecResult } from "@/lib/ssh/types";
import { UpdaterError } from "@/lib/errors";

/** A scan runs under a 120 s budget and caps every command at 30 s. */
export const DISCOVERY_COMMAND_TIMEOUT_MS = 30_000;

/** Prefixes a discovery command with the C locale required by the spec. */
export function lc(command: string): string {
  return `LC_ALL=C ${command}`;
}

function commandTimeoutMs(ctx: ExecContext): number {
  if (ctx.timeoutMs > 0) {
    return Math.min(ctx.timeoutMs, DISCOVERY_COMMAND_TIMEOUT_MS);
  }
  return DEFAULT_EXEC_TIMEOUT_MS;
}

/**
 * Runs one discovery command in the scan session with the C locale, the
 * per-command timeout and an output cap. Non-zero exit codes are returned to
 * the caller so steps whose exit code carries meaning (`command -v`, test -e,
 * optional compose flags) can decide what to do.
 */
export function runDiscoveryCommand(
  ctx: ExecContext,
  command: string,
  maxBytes = DEFAULT_MAX_OUTPUT_BYTES,
): Promise<ExecResult> {
  return ctx.executor.exec(lc(command), {
    timeoutMs: commandTimeoutMs(ctx),
    maxBytes,
    signal: ctx.signal,
  });
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

/** Runs a command that must succeed; failures become `COMMAND_FAILED`. */
export async function requireSuccess(
  ctx: ExecContext,
  command: string,
  label: string,
  maxBytes?: number,
): Promise<ExecResult> {
  const result = await runDiscoveryCommand(ctx, command, maxBytes);
  if (result.code !== 0) {
    const detail = firstLine(result.stderr) || firstLine(result.stdout);
    throw new UpdaterError(
      "COMMAND_FAILED",
      `${label} failed with exit code ${result.code}${detail === "" ? "" : `: ${detail}`}`,
    );
  }
  return result;
}

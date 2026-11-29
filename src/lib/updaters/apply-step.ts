import type { ErrorCode } from "@/lib/errors";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecContext,
  type ExecResult,
  type LogSink,
} from "@/lib/ssh/types";

import type { ApplyResult, CommandPreview } from "./types";

/** The step an apply command performs, so strategies can map failures. */
export type ApplyStepRole =
  | "check-dirty"
  | "git-pull"
  | "pull-images"
  | "build"
  | "up"
  | "update-command"
  | "restart"
  | "status";

export interface ApplyStep extends CommandPreview {
  role: ApplyStepRole;
}

/** Converts an internal apply plan into the public preview shape. */
export function previewOf(steps: readonly ApplyStep[]): CommandPreview[] {
  return steps.map(({ label, command }) => ({ label, command }));
}

/**
 * Runs one apply command through the streaming executor so the job log receives
 * the command and its live output. Timeout and abort signal come from the
 * caller's `ExecContext` (1800 s for apply jobs).
 */
export function runApplyStep(ctx: ExecContext, log: LogSink, step: ApplyStep): Promise<ExecResult> {
  log.info(step.label);

  return ctx.executor.stream(step.command, log, {
    timeoutMs: ctx.timeoutMs > 0 ? ctx.timeoutMs : DEFAULT_EXEC_TIMEOUT_MS,
    maxBytes: DEFAULT_MAX_OUTPUT_BYTES,
    signal: ctx.signal,
  });
}

/** Builds a failed `ApplyResult` with a short, single-line explanation. */
export function applyFailure(
  errorCode: ErrorCode,
  errorMessage: string,
  details: Record<string, unknown> = {},
): ApplyResult {
  return { success: false, errorCode, errorMessage, details };
}

/** First non-empty stderr/stdout line of a failed command. */
export function failureDetail(result: ExecResult): string {
  const firstLine = (text: string) => text.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const detail = firstLine(result.stderr) || firstLine(result.stdout);
  return detail === "" ? "" : `: ${detail}`;
}

/** Human-readable command failure used in `ApplyResult.errorMessage`. */
export function commandFailure(description: string, result: ExecResult): string {
  return `${description} failed with exit code ${result.code}${failureDetail(result)}`;
}

/**
 * `git pull --ff-only` refuses both true divergence and unrelated histories.
 * Any other failure (network, missing ref, ...) stays `GIT_PULL_FAILED`.
 */
export function isDiverged(result: ExecResult): boolean {
  const text = `${result.stderr}\n${result.stdout}`;
  return /(diverg|not possible to fast-forward|non-fast-forward|no common ancestor)/i.test(text);
}

/**
 * Runs steps in order and stops at the first failed command. `status` steps are
 * informational (container status probes): their failure never fails the apply.
 * Thrown transport errors are rethrown so job cancellation/timeouts stay
 * visible to the worker.
 */
export async function runApplyPlan(
  ctx: ExecContext,
  log: LogSink,
  steps: readonly ApplyStep[],
  mapFailure: (step: ApplyStep, result: ExecResult) => ApplyResult | null,
): Promise<ApplyResult> {
  for (const step of steps) {
    const result = await runApplyStep(ctx, log, step);

    if (result.code === 0) {
      if (step.role === "check-dirty" && result.stdout.trim() !== "") {
        return applyFailure(
          "GIT_DIRTY",
          "Working tree has local changes; commit or stash them before updating",
          { command: step.command },
        );
      }
      continue;
    }

    if (step.role === "status") {
      log.info(`Status probe failed (ignored): ${step.command}`);
      continue;
    }

    const failure = mapFailure(step, result);
    if (failure !== null) {
      return failure;
    }
  }

  return { success: true, details: {} };
}

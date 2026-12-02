import type { CommandPlan, PlannedCommand } from "@/lib/domain/command-plan";
import type { ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";
import { updaterExecOptions, type ApplyResult, type ApplyRemoteChange } from "./types";

/**
 * Executes exactly the steps of an immutable command plan. The plan is the
 * single source of truth: no command is derived or reordered at execution time.
 *
 * Best-effort (`stopOnFailure: false`) steps never turn a successful apply into
 * a failure. A failure after a completed mutation is `confirmed`; a failure of
 * the first attempted mutation is conservatively `possible`.
 */
export async function executePlan(
  ctx: ExecContext,
  log: LogSink,
  plan: CommandPlan,
  failureCode: (step: PlannedCommand, result: ExecResult | null) => ErrorCode,
  inspectStep?: (step: PlannedCommand, result: ExecResult) => ErrorCode | null,
): Promise<ApplyResult> {
  let mutationsSucceeded = 0;

  for (const step of plan.steps) {
    let result: ExecResult | null = null;

    try {
      result = await ctx.executor.stream(step.command, log, updaterExecOptions(ctx));
    } catch {
      if (!step.stopOnFailure) {
        logBestEffortFailure(log, step, null);
        continue;
      }

      return failure(step, failureCode(step, null), failureRemoteChange(step, mutationsSucceeded));
    }

    if (result.truncated === true || result.code !== 0) {
      if (!step.stopOnFailure) {
        logBestEffortFailure(log, step, result);
        continue;
      }

      return failure(
        step,
        failureCode(step, result),
        failureRemoteChange(step, mutationsSucceeded),
      );
    }

    const inspected = inspectStep?.(step, result) ?? null;
    if (inspected !== null) {
      return failure(step, inspected, failureRemoteChange(step, mutationsSucceeded));
    }

    if (step.mutating) {
      mutationsSucceeded += 1;
    }
  }

  return {
    success: true,
    phase: "complete",
    remoteChange: mutationsSucceeded > 0 ? "confirmed" : "none",
  };
}

/**
 * Distinguishes a rejected fast-forward (diverged branches) from an ordinary
 * transport/authentication failure of `git pull --ff-only`.
 */
export function gitPullFailureCode(result: ExecResult | null): ErrorCode {
  if (result !== null) {
    const output = `${result.stdout}\n${result.stderr}`;
    if (
      /diverg|not possible to fast-forward|non-fast-forward|would be overwritten by merge/i.test(
        output,
      )
    ) {
      return "GIT_DIVERGED";
    }
  }

  return "GIT_PULL_FAILED";
}

function failureRemoteChange(step: PlannedCommand, mutationsSucceeded: number): ApplyRemoteChange {
  if (step.phase === "preflight") {
    return "none";
  }
  if (mutationsSucceeded > 0) {
    return "confirmed";
  }
  if (step.mutating) {
    return "possible";
  }

  return "none";
}

function failure(
  step: PlannedCommand,
  errorCode: ErrorCode,
  remoteChange: ApplyRemoteChange,
): ApplyResult {
  return {
    success: false,
    errorCode,
    phase: step.phase,
    remoteChange,
  };
}

function logBestEffortFailure(log: LogSink, step: PlannedCommand, result: ExecResult | null): void {
  const detail = result === null ? "command threw" : `exit ${result.code}`;
  log.info(`Best-effort step failed (${detail}): ${step.command}`);
}

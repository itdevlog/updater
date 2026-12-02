import type { CommandPlan, PlannedCommand } from "@/lib/domain/command-plan";
import type { ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult } from "@/lib/ssh/types";
import { executePlan } from "@/lib/updaters/execution";
import type { ApplyResult } from "@/lib/updaters/types";
import { isAptLockError } from "./parsers";

/**
 * Executes exactly the supplied immutable apt plan. The plan is never rebuilt,
 * reconnected, or retried: a transport failure of the upgrade is reported as
 * `possible`, while a returned apt lock error proves no mutation started.
 */
export async function applyApt(ctx: ExecContext, plan: CommandPlan): Promise<ApplyResult> {
  const result = await executePlan(ctx, ctx.log, plan, aptFailureCode);

  if (!result.success && result.errorCode === "APT_LOCKED" && result.remoteChange === "possible") {
    return { ...result, remoteChange: "none" };
  }

  return result;
}

function aptFailureCode(step: PlannedCommand, result: ExecResult | null): ErrorCode {
  if (step.phase === "preflight") {
    return "SUDO_REQUIRED";
  }

  if (result !== null && isAptLockError(`${result.stderr}\n${result.stdout}`)) {
    return "APT_LOCKED";
  }

  return "APT_FAILED";
}

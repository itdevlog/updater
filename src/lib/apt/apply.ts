import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecContext,
} from "@/lib/ssh/types";

import {
  buildAptUpgradeCommand,
  classifyAptFailure,
  sudoFailure,
  thrownAptFailure,
  type AptFailure,
} from "./commands";
import type { AptApplyResult } from "./types";

function failureResult(failure: AptFailure): AptApplyResult {
  return { success: false, errorCode: failure.code, errorMessage: failure.message };
}

/**
 * Applies pending apt upgrades with the exact noninteractive command from the
 * design. No dist-upgrade, no autoremove and no automatic reboot are used.
 * Cancellation is rethrown; other errors become a failed result. The
 * post-apply recheck belongs to the job handler so it can persist results.
 */
export async function applyApt(ctx: ExecContext): Promise<AptApplyResult> {
  try {
    const sudo = await sudoFailure(ctx);
    if (sudo !== null) {
      return failureResult(sudo);
    }

    const result = await ctx.executor.stream(buildAptUpgradeCommand(ctx.isRoot), ctx.log, {
      timeoutMs: ctx.timeoutMs > 0 ? ctx.timeoutMs : DEFAULT_EXEC_TIMEOUT_MS,
      maxBytes: DEFAULT_MAX_OUTPUT_BYTES,
      signal: ctx.signal,
    });

    if (result.code !== 0) {
      return failureResult(classifyAptFailure(result, "apt-get upgrade"));
    }

    return { success: true };
  } catch (error) {
    return failureResult(thrownAptFailure(ctx, error));
  }
}

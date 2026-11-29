import type { PackageUpdateInfo } from "@/lib/discovery/types";
import type { ErrorCode } from "@/lib/errors";

export type { PackageUpdateInfo } from "@/lib/discovery/types";

/** Hard wall-clock budget for one apt operation (check or apply). */
export const APT_CHECK_TIMEOUT_MS = 3_600_000;

/** Hard wall-clock budget for one mutating `apt_apply` job. */
export const APT_APPLY_TIMEOUT_MS = 3_600_000;

/** Result of an apt update check. Failed checks carry a code instead of throwing. */
export interface AptCheckResult {
  packages: PackageUpdateInfo[];
  rebootRequired: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

/** Outcome of applying pending apt upgrades. */
export interface AptApplyResult {
  success: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

import type { PackageUpdateInfo } from "@/lib/discovery/types";
import type { ErrorCode } from "@/lib/errors";

/** Result of one APT availability check. */
export interface AptCheckResult {
  packages: PackageUpdateInfo[];
  rebootRequired: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

export interface AptPlanInput {
  /** Whether the SSH user is root; non-root commands use `sudo -n`. */
  isRoot: boolean;
}

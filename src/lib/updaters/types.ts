import type { CommandPlan, CommandPreview } from "@/lib/domain/command-plan";
import type { Service } from "@/lib/domain/service";
import type { CheckResult, ServiceStatus, ServiceType } from "@/lib/domain/types";
import type { ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecOptions, LogSink } from "@/lib/ssh/types";

export type ApplyPhase = "preflight" | "mutate" | "postcheck" | "complete";
export type ApplyRemoteChange = "none" | "possible" | "confirmed";

export interface ApplyRecheck {
  attempted: boolean;
  errorCode?: ErrorCode;
}

/** Result of executing an update plan. */
export interface ApplyResult {
  success: boolean;
  errorCode?: ErrorCode;
  phase: ApplyPhase;
  remoteChange: ApplyRemoteChange;
  recheck?: ApplyRecheck;
}

/**
 * A single service update strategy. Strategies are pure: they receive an
 * `ExecContext` and never reach repositories or persistence directly.
 */
export interface UpdateStrategy<S extends Service = Service> {
  readonly type: ServiceType;
  check(ctx: ExecContext, service: S): Promise<CheckResult>;
  buildPlan(service: S): CommandPlan;
  preview(service: S): CommandPreview[];
  apply(ctx: ExecContext, service: S, log: LogSink, plan: CommandPlan): Promise<ApplyResult>;
}

export interface ImageCheck {
  image: string;
  status: ServiceStatus;
  /** First local RepoDigest, or null when the local image is unavailable. */
  localDigest: string | null;
  localDigests: string[];
  /**
   * Digest returned by the remote manifest, if any. Only an `index` digest is
   * ever compared with RepoDigests; a `platform` digest is informational.
   */
  remoteDigest: string | null;
  remoteKind: "index" | "platform" | null;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

export interface ImageCheckResult {
  status: ServiceStatus;
  arch: string | null;
  images: ImageCheck[];
}

export const UPDATER_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Every updater command runs under the C locale. */
export function updaterCommand(command: string): string {
  return `LC_ALL=C ${command}`;
}

export function updaterExecOptions(
  ctx: ExecContext,
  maxBytes = UPDATER_MAX_OUTPUT_BYTES,
): ExecOptions {
  return {
    timeoutMs: Math.max(1, Math.floor(ctx.timeoutMs)),
    maxBytes,
    signal: ctx.signal,
  };
}

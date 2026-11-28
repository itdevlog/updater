import type { Service } from "@/lib/domain/service";
import type { CheckResult, ServiceType } from "@/lib/domain/types";
import type { ErrorCode } from "@/lib/errors";
import type { ExecContext, LogSink } from "@/lib/ssh/types";

export type { CheckResult };

/** One command shown to the user before an update is applied. */
export interface CommandPreview {
  /** Short purpose of the command, e.g. "pull images". */
  label: string;
  /** Exact command line, with every server-derived value shell-quoted. */
  command: string;
}

/** Outcome of applying an update strategy to one service. */
export interface ApplyResult {
  success: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
  details: Record<string, unknown>;
}

/**
 * One update strategy per service type. `check` is read-only; `apply` mutates
 * the remote host and streams through `log`; `preview` is synchronous and
 * returns the commands `apply` would run.
 */
export interface UpdateStrategy {
  type: ServiceType;
  check(ctx: ExecContext, service: Service): Promise<CheckResult>;
  apply(ctx: ExecContext, service: Service, log: LogSink): Promise<ApplyResult>;
  preview(service: Service): CommandPreview[];
}

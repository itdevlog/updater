import type { ErrorCode } from "@/lib/errors";

export const JOB_KINDS = ["scan", "check", "apply", "apt_check", "apt_apply"] as const;

export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** Statuses a job can be finished with. */
export type JobResultStatus = "succeeded" | "failed" | "cancelled" | "interrupted";

/** Statuses that still occupy a queue slot. */
export const ACTIVE_JOB_STATUSES = ["queued", "running"] as const;

export type ActiveJobStatus = (typeof ACTIVE_JOB_STATUSES)[number];

export const JOB_CREATORS = ["user", "scheduler"] as const;

export type JobCreator = (typeof JOB_CREATORS)[number];

export const JOB_LOG_STREAMS = ["stdout", "stderr", "system"] as const;

export type JobLogStream = (typeof JOB_LOG_STREAMS)[number];

export interface JobResult {
  status: JobResultStatus;
  exitCode?: number;
  errorCode?: ErrorCode;
  errorMessage?: string;
  finishedAt: number;
}

export interface CreateJobInput {
  kind: JobKind;
  serverId: string;
  serviceId?: string;
  batchId?: string;
  createdBy?: JobCreator;
}

export function isJobKind(value: string): value is JobKind {
  return (JOB_KINDS as readonly string[]).includes(value);
}

/**
 * True when an apply job pulled source successfully but the subsequent build
 * failed: files on the server are already updated while the service still runs
 * the old version. Drives the extra warning on the job detail page.
 */
export function isBuildFailedApply(kind: string, errorCode: string | null): boolean {
  return kind === "apply" && errorCode === "BUILD_FAILED";
}

export function isJobStatus(value: string): value is JobStatus {
  return (JOB_STATUSES as readonly string[]).includes(value);
}

export function isJobLogStream(value: string): value is JobLogStream {
  return (JOB_LOG_STREAMS as readonly string[]).includes(value);
}

import type { JobLogRow, JobRow } from "@/lib/db/schema";
import type { JobKind, JobStatus } from "@/lib/domain/job";

export {
  ACTIVE_JOB_STATUSES,
  JOB_CREATORS,
  JOB_KINDS,
  JOB_LOG_STREAMS,
  JOB_STATUSES,
  isJobKind,
  isJobLogStream,
  isJobStatus,
} from "@/lib/domain/job";
export type {
  ActiveJobStatus,
  CreateJobInput,
  JobCreator,
  JobKind,
  JobLogStream,
  JobResult,
  JobResultStatus,
  JobStatus,
} from "@/lib/domain/job";
export type { JobLogRow, JobRow };

export const DEFAULT_JOB_PAGE_SIZE = 50;

export interface JobListFilter {
  status?: JobStatus;
  kind?: JobKind;
  serverId?: string;
  serviceId?: string;
  batchId?: string;
}

export interface JobListPage {
  /** Maximum number of rows to return. Defaults to 50. */
  limit?: number;
  /** Number of rows to skip. Defaults to 0. */
  offset?: number;
}

export interface JobListResult {
  rows: JobRow[];
  total: number;
}

export interface ClaimNextJobOptions {
  /** Servers already being processed by the worker. */
  activeServers: ReadonlySet<string>;
  /** Timestamp stored in `startedAt` for the claimed job. */
  now: number;
}

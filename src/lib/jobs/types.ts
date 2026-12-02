import type { JobRow } from "@/lib/db/schema";
import type { JobKind, JobResult, JobStatus, JobStream } from "@/lib/domain/job";
import type { ErrorCode } from "@/lib/errors";

export type { JobLogRow, JobRow } from "@/lib/db/schema";
export * from "@/lib/domain/job";

export interface EnqueueResult {
  outcome: "created" | "duplicate";
  job: JobRow;
}

export interface CreateBatchResult {
  batchId: string;
  items: EnqueueResult[];
}

export interface JobListFilter {
  status?: JobStatus;
  kind?: JobKind;
  serverId?: string;
  serviceId?: string;
  batchId?: string;
}

export type JobPageSize = 50 | 100;

export interface JobPageRequest {
  page: number;
  pageSize: JobPageSize;
}

export interface JobPage {
  rows: JobRow[];
  total: number;
}

export interface ClaimOptions {
  activeServers: ReadonlySet<string>;
  now: number;
}

export interface FinishJobInput {
  status: "succeeded" | "failed" | "interrupted" | "cancelled";
  finishedAt: number;
  errorCode?: ErrorCode;
  errorMessage?: string;
  result?: JobResult;
}

export interface AppendJobLogInput {
  stream: JobStream;
  chunk: string;
  createdAt?: number;
}

export interface BatchDeleteOptions {
  batchSize?: number;
  maxBatches?: number;
}

export const DEFAULT_BATCH_DELETE_OPTIONS = {
  batchSize: 500,
  maxBatches: 10,
} as const;

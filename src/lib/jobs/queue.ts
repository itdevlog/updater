/**
 * Queue primitives consumed by the worker, scheduler, and jobs API. The
 * implementation lives next to the other job repository operations so every
 * state transition uses the same short atomic SQL updates.
 */
export {
  cancelQueuedJob,
  claimNextJob,
  countRunningJobs,
  createBatch,
  enqueueJob,
  finishJob,
  getJob,
  hasActiveJobForServer,
  hasActiveJobForService,
  listJobs,
  recoverRunningJobs,
  requestRunningCancellation,
} from "@/lib/db/repositories/jobs";

export type {
  ClaimOptions,
  CreateBatchResult,
  EnqueueResult,
  FinishJobInput,
  JobListFilter,
  JobPage,
  JobPageRequest,
} from "@/lib/jobs/types";

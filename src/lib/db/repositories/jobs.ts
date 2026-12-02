import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "@/lib/db/client";
import { batchItems, jobs, services, type BatchItemRow, type JobRow } from "@/lib/db/schema";
import {
  ACTIVE_JOB_STATUSES,
  assertValidCreateJobInput,
  isJobKind,
  isJobStatus,
  isTerminalJobStatus,
  serializeJobPayload,
  serializeJobResult,
  type CreateJobInput,
  type JobResult,
} from "@/lib/domain/job";
import type {
  ClaimOptions,
  CreateBatchResult,
  EnqueueResult,
  FinishJobInput,
  JobListFilter,
  JobPage,
  JobPageRequest,
} from "@/lib/jobs/types";
import { UpdaterError } from "@/lib/errors";

export type {
  CreateBatchResult,
  EnqueueResult,
  FinishJobInput,
  JobListFilter,
  JobPage,
  JobPageRequest,
  JobRow,
};
export type { CreateJobInput, JobKind, JobPayload, JobResult, JobStatus } from "@/lib/domain/job";

type JobExecutor = Pick<Database, "select" | "insert" | "update">;

export function enqueueJob(db: Database, input: CreateJobInput): EnqueueResult {
  return db.transaction((tx) => enqueueWithin(tx, input), { behavior: "immediate" });
}

/**
 * Creates one batch id and enqueues every item inside a single short
 * transaction. Duplicates keep their own original job and outcome.
 */
export function createBatch(db: Database, inputs: readonly CreateJobInput[]): CreateBatchResult {
  const batchId = nanoid();

  return db.transaction(
    (tx) => ({
      batchId,
      items: inputs.map((input) => enqueueWithin(tx, { ...input, batchId })),
    }),
    { behavior: "immediate" },
  );
}

export type BatchOutcome = "created" | "skipped" | "unsupported" | "failed";

export interface BatchItemRecord {
  serviceId: string;
  outcome: BatchOutcome;
  jobId?: string | null;
  code?: string | null;
  errorMessage?: string | null;
  position?: number;
}

/**
 * Creates the batch, its jobs and the per-item outcome ledger in one short
 * transaction. The ledger therefore cannot be lost when only some items are
 * enqueued or the HTTP response fails after the write.
 */
export function createBatchWithLedger(
  db: Database,
  inputs: readonly CreateJobInput[],
  buildItems: (batchId: string, enqueued: CreateBatchResult["items"]) => BatchItemRecord[],
  now = Date.now(),
): CreateBatchResult {
  const batchId = nanoid();

  return db.transaction(
    (tx) => {
      const items = inputs.map((input) => enqueueWithin(tx, { ...input, batchId }));
      const ledger = buildItems(batchId, items);

      if (ledger.length > 0) {
        insertBatchItems(tx, batchId, ledger, now);
      }

      return { batchId, items };
    },
    { behavior: "immediate" },
  );
}

/** Removes ledger history when the requested service itself is deleted. */
export function deleteBatchItemsForService(db: Database, serviceId: string): void {
  db.delete(batchItems).where(eq(batchItems.serviceId, serviceId)).run();
}

/** Server deletion cascades services, so clean their ledger rows explicitly. */
export function deleteBatchItemsForServer(db: Database, serverId: string): void {
  const serviceIds = db
    .select({ id: services.id })
    .from(services)
    .where(eq(services.serverId, serverId));

  db.delete(batchItems).where(inArray(batchItems.serviceId, serviceIds)).run();
}

/** Test/repair seam for recording a ledger without enqueueing jobs. */
export function recordBatchItems(
  db: Database,
  batchId: string,
  items: readonly BatchItemRecord[],
  now = Date.now(),
): void {
  db.transaction((tx) => insertBatchItems(tx, batchId, items, now), { behavior: "immediate" });
}

export function listBatchItems(
  db: Database,
  batchId: string,
): Array<{
  serviceId: string;
  outcome: BatchOutcome;
  jobId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  position: number;
}> {
  return db
    .select({
      serviceId: batchItems.serviceId,
      outcome: batchItems.outcome,
      jobId: batchItems.jobId,
      errorCode: batchItems.errorCode,
      errorMessage: batchItems.errorMessage,
      position: batchItems.position,
    })
    .from(batchItems)
    .where(eq(batchItems.batchId, batchId))
    .orderBy(asc(batchItems.position))
    .all()
    .map((row) => ({
      ...row,
      outcome: isBatchOutcome(row.outcome) ? row.outcome : "failed",
    }));
}

function insertBatchItems(
  tx: Pick<Database, "insert">,
  batchId: string,
  items: readonly BatchItemRecord[],
  now: number,
): void {
  items.forEach((item, index) => {
    const row: typeof batchItems.$inferInsert = {
      id: nanoid(),
      batchId,
      position: item.position ?? index,
      serviceId: item.serviceId,
      outcome: item.outcome,
      jobId: item.jobId ?? null,
      errorCode: item.code ?? null,
      errorMessage: item.errorMessage ?? null,
      createdAt: now,
    };

    tx.insert(batchItems).values(row).run();
  });
}

function isBatchOutcome(value: string): value is BatchOutcome {
  return (
    value === "created" || value === "skipped" || value === "unsupported" || value === "failed"
  );
}

export type { BatchItemRow };

export function getJob(db: Database, id: string): JobRow | undefined {
  return db.select().from(jobs).where(eq(jobs.id, id)).get();
}

export function listJobs(
  db: Database,
  filter: JobListFilter = {},
  page: JobPageRequest = { page: 1, pageSize: 50 },
): JobPage {
  const conditions = [];

  if (filter.status !== undefined) {
    if (!isJobStatus(filter.status)) {
      throw validationError(`Invalid job status "${String(filter.status)}"`);
    }
    conditions.push(eq(jobs.status, filter.status));
  }
  if (filter.kind !== undefined) {
    if (!isJobKind(filter.kind)) {
      throw validationError(`Invalid job kind "${String(filter.kind)}"`);
    }
    conditions.push(eq(jobs.kind, filter.kind));
  }
  if (filter.serverId !== undefined) {
    conditions.push(eq(jobs.serverId, filter.serverId));
  }
  if (filter.serviceId !== undefined) {
    conditions.push(eq(jobs.serviceId, filter.serviceId));
  }
  if (filter.batchId !== undefined) {
    conditions.push(eq(jobs.batchId, filter.batchId));
  }
  if (!Number.isInteger(page.page) || page.page < 1) {
    throw validationError("Job page must be a positive integer");
  }
  if (page.pageSize !== 50 && page.pageSize !== 100) {
    throw validationError("Job pageSize must be 50 or 100");
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = db
    .select()
    .from(jobs)
    .where(where)
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(page.pageSize)
    .offset((page.page - 1) * page.pageSize)
    .all();
  const total = db
    .select({ count: sql<number>`count(*)` })
    .from(jobs)
    .where(where)
    .get();

  return { rows, total: Number(total?.count ?? 0) };
}

/**
 * Claims the oldest queued job whose server is neither in the worker's
 * in-memory active set nor already running a job in the database. The
 * `queued -> running` update is conditional, so two claimers cannot both win.
 */
export function claimNextJob(db: Database, options: ClaimOptions): JobRow | null {
  const activeServers = options.activeServers ?? new Set<string>();
  const now = options.now ?? Date.now();

  return db.transaction(
    (tx) => {
      const runningServers = new Set(
        tx
          .select({ serverId: jobs.serverId })
          .from(jobs)
          .where(eq(jobs.status, "running"))
          .all()
          .map((row) => row.serverId),
      );
      const candidates = tx
        .select()
        .from(jobs)
        .where(eq(jobs.status, "queued"))
        .orderBy(asc(jobs.createdAt), asc(jobs.id))
        .all();

      for (const candidate of candidates) {
        if (activeServers.has(candidate.serverId) || runningServers.has(candidate.serverId)) {
          continue;
        }

        const changes = tx
          .update(jobs)
          .set({ status: "running", startedAt: now })
          .where(and(eq(jobs.id, candidate.id), eq(jobs.status, "queued")))
          .run().changes;
        if (changes > 0) {
          return tx.select().from(jobs).where(eq(jobs.id, candidate.id)).get() ?? null;
        }
      }

      return null;
    },
    { behavior: "immediate" },
  );
}

/**
 * Finishes a running job. A requested cancellation wins over a late success:
 * a `succeeded` transition is refused while `cancelRequestedAt` is set and the
 * worker must finish the job as `cancelled` instead.
 */
export function finishJob(db: Database, id: string, input: FinishJobInput): boolean {
  if (!isTerminalJobStatus(input.status)) {
    throw validationError(`Cannot finish a job as "${String(input.status)}"`);
  }

  const values: Partial<typeof jobs.$inferInsert> = {
    status: input.status,
    finishedAt: input.finishedAt,
  };
  if (input.errorCode !== undefined) {
    values.errorCode = input.errorCode;
  }
  if (input.errorMessage !== undefined) {
    values.errorMessage = input.errorMessage;
  }
  if (input.result !== undefined) {
    values.result = serializeJobResult(input.result);
  }

  const conditions = [eq(jobs.id, id), eq(jobs.status, "running")];
  if (input.status === "succeeded") {
    conditions.push(isNull(jobs.cancelRequestedAt));
  }

  return (
    db
      .update(jobs)
      .set(values)
      .where(and(...conditions))
      .run().changes > 0
  );
}

/**
 * Persists a structured result for a job whose terminal transition is written
 * separately (for example a failed apply whose error is thrown to the worker).
 */
export function setJobResult(db: Database, id: string, result: JobResult): boolean {
  return (
    db
      .update(jobs)
      .set({ result: serializeJobResult(result) })
      .where(eq(jobs.id, id))
      .run().changes > 0
  );
}

/** Marks every running job as interrupted after a process restart. */
export function recoverRunningJobs(db: Database, now: number): number {
  return db
    .update(jobs)
    .set({ status: "interrupted", finishedAt: now })
    .where(eq(jobs.status, "running"))
    .run().changes;
}

export function hasActiveJobForService(db: Database, serviceId: string): boolean {
  return (
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.serviceId, serviceId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
      .get() !== undefined
  );
}

export function hasActiveJobForServer(db: Database, serverId: string): boolean {
  return (
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.serverId, serverId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
      .get() !== undefined
  );
}

/** Atomically cancels a queued job of any kind, including apply. */
export function cancelQueuedJob(db: Database, id: string, now: number): boolean {
  return (
    db
      .update(jobs)
      .set({ status: "cancelled", finishedAt: now })
      .where(and(eq(jobs.id, id), eq(jobs.status, "queued")))
      .run().changes > 0
  );
}

/**
 * Requests cancellation of a running read-only job. Running applies cannot be
 * cancelled because their remote effect may already have happened.
 */
export function requestRunningCancellation(db: Database, id: string, now: number): boolean {
  return db.transaction(
    (tx) => {
      const row = tx
        .select({ kind: jobs.kind, status: jobs.status })
        .from(jobs)
        .where(eq(jobs.id, id))
        .get();
      if (row === undefined || row.status !== "running") {
        return false;
      }
      if (row.kind === "apply" || row.kind === "apt_apply") {
        throw new UpdaterError(
          "JOB_NOT_CANCELLABLE",
          `Running ${row.kind} job ${id} cannot be cancelled`,
        );
      }

      return (
        tx
          .update(jobs)
          .set({ cancelRequestedAt: sql`coalesce(${jobs.cancelRequestedAt}, ${now})` })
          .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
          .run().changes > 0
      );
    },
    { behavior: "immediate" },
  );
}

export function countRunningJobs(db: Database): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(jobs)
    .where(eq(jobs.status, "running"))
    .get();

  return Number(row?.count ?? 0);
}

function enqueueWithin(db: JobExecutor, input: CreateJobInput): EnqueueResult {
  assertValidCreateJobInput(input);
  const payload = serializeJobPayload(input.kind, input.payload);
  assertServiceOwnership(db, input);

  const active = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.serverId, input.serverId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
    .orderBy(asc(jobs.createdAt), asc(jobs.id))
    .all();
  const conflict = active.find((existing) => conflictsWith(input, existing));
  if (conflict !== undefined) {
    return { outcome: "duplicate", job: conflict };
  }

  const id = nanoid();
  const lastCreatedAt = db
    .select({ value: sql<number | null>`max(${jobs.createdAt})` })
    .from(jobs)
    .get()?.value;
  // A monotonic timestamp keeps enqueue order stable even when several jobs are
  // created within the same millisecond, which is required by FIFO claiming.
  const createdAt = Math.max(Date.now(), Number(lastCreatedAt ?? 0) + 1);

  db.insert(jobs)
    .values({
      id,
      kind: input.kind,
      serverId: input.serverId,
      serviceId: input.serviceId ?? null,
      batchId: input.batchId ?? null,
      status: "queued",
      createdAt,
      createdBy: input.createdBy ?? "user",
      payload,
    })
    .run();

  const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
  if (row === undefined) {
    throw new Error(`Inserted job ${id} could not be read back`);
  }

  return { outcome: "created", job: row };
}

/**
 * Dedup is scoped to equivalent operations on the same service plus genuinely
 * server-wide operations. Independent service-scoped jobs may queue together
 * on one server; claiming serializes them.
 */
function conflictsWith(input: CreateJobInput, existing: JobRow): boolean {
  const inputServiceId = input.serviceId ?? null;

  if (isServerWide(input.kind, inputServiceId) || isServerWide(existing.kind, existing.serviceId)) {
    return true;
  }

  return inputServiceId !== null && inputServiceId === existing.serviceId;
}

function isServerWide(kind: string, serviceId: string | null): boolean {
  return (
    kind === "scan" ||
    kind === "apt_check" ||
    kind === "apt_apply" ||
    (kind === "check" && serviceId === null)
  );
}

function assertServiceOwnership(db: JobExecutor, input: CreateJobInput): void {
  if (input.serviceId === undefined || input.serviceId === null) {
    return;
  }

  const service = db
    .select({ serverId: services.serverId })
    .from(services)
    .where(eq(services.id, input.serviceId))
    .get();
  if (service === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service ${input.serviceId} not found`);
  }
  if (service.serverId !== input.serverId) {
    throw validationError(
      `Service ${input.serviceId} belongs to server ${service.serverId}, not ${input.serverId}`,
    );
  }
}

function validationError(message: string): UpdaterError {
  return new UpdaterError("VALIDATION_ERROR", message);
}

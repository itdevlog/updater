import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { jobLogs, jobs, type JobLogRow } from "@/lib/db/schema";
import { isJobStream } from "@/lib/domain/job";
import {
  DEFAULT_BATCH_DELETE_OPTIONS,
  type AppendJobLogInput,
  type BatchDeleteOptions,
} from "@/lib/jobs/types";
import { UpdaterError } from "@/lib/errors";

export type { AppendJobLogInput, BatchDeleteOptions, JobLogRow };

const DEFAULT_LOG_PAGE_SIZE = 1000;

/**
 * Appends a log chunk, allocating the next per-job sequence number and adding
 * the UTF-8 byte length to `jobs.logBytes` in the same short transaction.
 */
export function appendJobLog(db: Database, jobId: string, entry: AppendJobLogInput): number {
  if (!isJobStream(entry.stream)) {
    throw validationError(`Invalid log stream "${String(entry.stream)}"`);
  }
  if (typeof entry.chunk !== "string") {
    throw validationError("Log chunk must be a string");
  }

  const createdAt = entry.createdAt ?? Date.now();
  const bytes = Buffer.byteLength(entry.chunk, "utf8");

  return db.transaction(
    (tx) => {
      const job = tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).get();
      if (job === undefined) {
        throw new UpdaterError("NOT_FOUND", `Job ${jobId} not found`);
      }

      const maxSeq =
        tx
          .select({ value: sql<number | null>`max(${jobLogs.seq})` })
          .from(jobLogs)
          .where(eq(jobLogs.jobId, jobId))
          .get()?.value ?? 0;
      const seq = Number(maxSeq) + 1;

      tx.insert(jobLogs)
        .values({
          jobId,
          seq,
          stream: entry.stream,
          chunk: entry.chunk,
          createdAt,
        })
        .run();
      tx.update(jobs)
        .set({ logBytes: sql`${jobs.logBytes} + ${bytes}` })
        .where(eq(jobs.id, jobId))
        .run();

      return seq;
    },
    { behavior: "immediate" },
  );
}

export function listJobLogsAfter(
  db: Database,
  jobId: string,
  afterSeq: number,
  limit = DEFAULT_LOG_PAGE_SIZE,
): JobLogRow[] {
  if (!Number.isInteger(limit) || limit <= 0) {
    return [];
  }

  return db
    .select()
    .from(jobLogs)
    .where(and(eq(jobLogs.jobId, jobId), gt(jobLogs.seq, afterSeq)))
    .orderBy(asc(jobLogs.seq))
    .limit(limit)
    .all();
}

/** True when at least one stored row exists before `beforeSeq` (exclusive). */
export function hasJobLogsBefore(db: Database, jobId: string, beforeSeq: number): boolean {
  return (
    db
      .select({ seq: jobLogs.seq })
      .from(jobLogs)
      .where(and(eq(jobLogs.jobId, jobId), lt(jobLogs.seq, beforeSeq)))
      .limit(1)
      .get() !== undefined
  );
}

export function getMaxLogSeq(db: Database, jobId: string): number {
  const row = db
    .select({ value: sql<number | null>`max(${jobLogs.seq})` })
    .from(jobLogs)
    .where(eq(jobLogs.jobId, jobId))
    .get();

  return Number(row?.value ?? 0);
}

/** Concatenates every stored chunk in sequence order for plain-text download. */
export function getJobLogText(db: Database, jobId: string): string {
  return db
    .select({ chunk: jobLogs.chunk })
    .from(jobLogs)
    .where(eq(jobLogs.jobId, jobId))
    .orderBy(asc(jobLogs.seq))
    .all()
    .map((row) => row.chunk)
    .join("");
}

/**
 * Deletes old log rows in bounded batches. Logs belonging to queued or running
 * jobs are never removed, and each batch is its own short transaction.
 */
export function deleteJobLogsBefore(
  db: Database,
  before: number,
  options: BatchDeleteOptions = {},
): number {
  const limits = normalizeBatchDeleteOptions(options);
  let deleted = 0;

  for (let batch = 0; batch < limits.maxBatches; batch += 1) {
    const changes = db.transaction(
      (tx) =>
        tx.run(sql`
          delete from ${jobLogs}
          where rowid in (
            select l.rowid
            from ${jobLogs} as l
            inner join ${jobs} as j on j.id = l.jobId
            where l.createdAt < ${before}
              and j.status not in ('queued', 'running')
            order by l.createdAt asc, l.jobId asc, l.seq asc
            limit ${limits.batchSize}
          )
        `).changes,
      { behavior: "immediate" },
    );

    deleted += changes;
    if (changes < limits.batchSize) {
      break;
    }
  }

  return deleted;
}

/**
 * Deletes old terminal jobs in bounded batches. Active jobs (queued/running)
 * are preserved; their logs are preserved by the join above as well.
 */
export function deleteJobsBefore(
  db: Database,
  before: number,
  options: BatchDeleteOptions = {},
): number {
  const limits = normalizeBatchDeleteOptions(options);
  let deleted = 0;

  for (let batch = 0; batch < limits.maxBatches; batch += 1) {
    const changes = db.transaction(
      (tx) =>
        tx.run(sql`
          delete from ${jobs}
          where id in (
            select id
            from ${jobs}
            where createdAt < ${before}
              and status not in ('queued', 'running')
            order by createdAt asc, id asc
            limit ${limits.batchSize}
          )
        `).changes,
      { behavior: "immediate" },
    );

    deleted += changes;
    if (changes < limits.batchSize) {
      break;
    }
  }

  return deleted;
}

function normalizeBatchDeleteOptions(options: BatchDeleteOptions): {
  batchSize: number;
  maxBatches: number;
} {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_DELETE_OPTIONS.batchSize;
  const maxBatches = options.maxBatches ?? DEFAULT_BATCH_DELETE_OPTIONS.maxBatches;

  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw validationError("batchSize must be a positive integer");
  }
  if (!Number.isInteger(maxBatches) || maxBatches < 0) {
    throw validationError("maxBatches must be a non-negative integer");
  }

  return { batchSize, maxBatches };
}

function validationError(message: string): UpdaterError {
  return new UpdaterError("VALIDATION_ERROR", message);
}

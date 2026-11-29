import { and, asc, eq, gt, lt, sql } from "drizzle-orm";

import type { JobLogStream } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";

import type { Database } from "../client";
import { jobLogs, jobs, type JobLogRow } from "../schema";

export type { JobLogRow } from "../schema";

export interface JobLogInput {
  stream: JobLogStream;
  chunk: string;
  createdAt?: number;
}

/**
 * Appends one log chunk to a job. `seq` is derived inside the transaction so
 * concurrent writers cannot collide, and `jobs.logBytes` is advanced by the
 * UTF-8 byte length of the chunk at the same time.
 */
export function appendJobLog(db: Database, jobId: string, entry: JobLogInput): number {
  const chunkBytes = Buffer.byteLength(entry.chunk, "utf8");
  const createdAt = entry.createdAt ?? Date.now();

  return db.transaction(
    (tx) => {
      const job = tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).get();
      if (job === undefined) {
        throw new UpdaterError("NOT_FOUND", `Job "${jobId}" not found`);
      }

      const maxRow = tx
        .select({ value: sql<number | null>`max(${jobLogs.seq})` })
        .from(jobLogs)
        .where(eq(jobLogs.jobId, jobId))
        .get();
      const seq = Number(maxRow?.value ?? 0) + 1;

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
        .set({ logBytes: sql`${jobs.logBytes} + ${chunkBytes}` })
        .where(eq(jobs.id, jobId))
        .run();

      return seq;
    },
    { behavior: "immediate" },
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

/** Returns log chunks with `seq` greater than `afterSeq`, oldest first. */
export function listJobLogsAfter(
  db: Database,
  jobId: string,
  afterSeq: number,
  limit = 500,
): JobLogRow[] {
  const safeLimit = Math.max(0, Math.trunc(limit));

  return db
    .select()
    .from(jobLogs)
    .where(and(eq(jobLogs.jobId, jobId), gt(jobLogs.seq, afterSeq)))
    .orderBy(asc(jobLogs.seq))
    .limit(safeLimit)
    .all();
}

/** Concatenates every stored chunk in sequence order. */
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

export function deleteJobLogsBefore(db: Database, before: number): number {
  return db.delete(jobLogs).where(lt(jobLogs.createdAt, before)).run().changes;
}

/** Deletes jobs older than `before`; their logs cascade. */
export function deleteJobsBefore(db: Database, before: number): number {
  return db.delete(jobs).where(lt(jobs.createdAt, before)).run().changes;
}

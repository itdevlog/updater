import { and, asc, count, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@/lib/db/client";
import { jobs, type JobRow } from "@/lib/db/schema";
import { ACTIVE_JOB_STATUSES } from "@/lib/domain/job";

import type { ClaimNextJobOptions } from "./types";

export { createBatch, createJob, finishJob, getJob, listJobs } from "@/lib/db/repositories/jobs";
export type { ClaimNextJobOptions, JobListFilter, JobListPage, JobListResult } from "./types";

/**
 * Claims the oldest queued job for a server that is neither already active in
 * the worker nor running a job in the database. The claim is a transaction and
 * writes `startedAt` from the caller's clock so recovery and tests are
 * deterministic.
 */
export function claimNextJob(db: Database, options: ClaimNextJobOptions): JobRow | null {
  const { activeServers, now } = options;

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
        .orderBy(asc(jobs.createdAt), asc(sql`jobs.rowid`))
        .all();

      const next = candidates.find(
        (job) => !activeServers.has(job.serverId) && !runningServers.has(job.serverId),
      );
      if (next === undefined) {
        return null;
      }

      return (
        tx
          .update(jobs)
          .set({ status: "running", startedAt: now })
          .where(and(eq(jobs.id, next.id), eq(jobs.status, "queued")))
          .returning()
          .get() ?? null
      );
    },
    { behavior: "immediate" },
  );
}

/** Marks every `running` job as `interrupted`, e.g. after a process restart. */
export function recoverRunningJobs(db: Database, now: number): number {
  return db
    .update(jobs)
    .set({ status: "interrupted", finishedAt: now })
    .where(eq(jobs.status, "running"))
    .run().changes;
}

export function hasActiveJobForServer(db: Database, serverId: string): boolean {
  const row = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.serverId, serverId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
    .limit(1)
    .get();

  return row !== undefined;
}

export function hasActiveJobForService(db: Database, serviceId: string): boolean {
  const row = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.serviceId, serviceId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
    .limit(1)
    .get();

  return row !== undefined;
}

/** Cancels a still-queued job. Running jobs are cancelled through the worker. */
export function cancelQueuedJob(db: Database, id: string, now = Date.now()): boolean {
  return (
    db
      .update(jobs)
      .set({ status: "cancelled", finishedAt: now })
      .where(and(eq(jobs.id, id), eq(jobs.status, "queued")))
      .run().changes > 0
  );
}

export function countRunningJobs(db: Database): number {
  const row = db.select({ value: count() }).from(jobs).where(eq(jobs.status, "running")).get();
  return Number(row?.value ?? 0);
}

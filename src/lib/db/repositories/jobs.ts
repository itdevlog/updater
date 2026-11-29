import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { nanoid } from "nanoid";

import {
  ACTIVE_JOB_STATUSES,
  type CreateJobInput,
  type JobKind,
  type JobResult,
} from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import {
  DEFAULT_JOB_PAGE_SIZE,
  type JobListFilter,
  type JobListPage,
  type JobListResult,
} from "@/lib/jobs/types";

import type { Database } from "../client";
import { jobs, type JobRow } from "../schema";

export type { JobRow } from "../schema";

function normalizeLimit(limit: number | undefined): number {
  const value = limit ?? DEFAULT_JOB_PAGE_SIZE;
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : DEFAULT_JOB_PAGE_SIZE;
}

function normalizeOffset(offset: number | undefined): number {
  const value = offset ?? 0;
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

export function createJob(db: Database, input: CreateJobInput): JobRow {
  const row = db
    .insert(jobs)
    .values({
      id: nanoid(),
      kind: input.kind,
      serverId: input.serverId,
      serviceId: input.serviceId ?? null,
      batchId: input.batchId ?? null,
      status: "queued",
      createdAt: Date.now(),
      createdBy: input.createdBy ?? "user",
    })
    .returning()
    .get();

  if (row === undefined) {
    throw new UpdaterError("INTERNAL", "Failed to create job");
  }

  return row;
}

/**
 * Creates one job per input, all sharing a freshly generated `batchId`.
 * Any `batchId` on the inputs is ignored so a batch cannot be split.
 */
export function createBatch(
  db: Database,
  inputs: readonly CreateJobInput[],
): { batchId: string; jobs: JobRow[] } {
  const batchId = nanoid();

  if (inputs.length === 0) {
    return { batchId, jobs: [] };
  }

  const createdAt = Date.now();
  const rows = db
    .insert(jobs)
    .values(
      inputs.map((input) => ({
        id: nanoid(),
        kind: input.kind,
        serverId: input.serverId,
        serviceId: input.serviceId ?? null,
        batchId,
        status: "queued",
        createdAt,
        createdBy: input.createdBy ?? "user",
      })),
    )
    .returning()
    .all();

  return { batchId, jobs: rows };
}

export function getJob(db: Database, id: string): JobRow | undefined {
  return db.select().from(jobs).where(eq(jobs.id, id)).get();
}

/** Lists jobs newest first, with an optional status/kind/server/batch filter. */
export function listJobs(
  db: Database,
  filter: JobListFilter = {},
  page: JobListPage = {},
): JobListResult {
  const conditions: SQL[] = [];

  if (filter.status !== undefined) {
    conditions.push(eq(jobs.status, filter.status));
  }
  if (filter.kind !== undefined) {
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

  const where = and(...conditions);
  const limit = normalizeLimit(page.limit);
  const offset = normalizeOffset(page.offset);

  const rows = db
    .select()
    .from(jobs)
    .where(where)
    .orderBy(desc(jobs.createdAt), desc(sql`jobs.rowid`))
    .limit(limit)
    .offset(offset)
    .all();

  const totalRow = db.select({ value: count() }).from(jobs).where(where).get();

  return { rows, total: Number(totalRow?.value ?? 0) };
}

/** Whether the server already has a queued or running job of this kind. */
export function hasActiveJobForServerKind(db: Database, serverId: string, kind: JobKind): boolean {
  const row = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.serverId, serverId),
        eq(jobs.kind, kind),
        inArray(jobs.status, [...ACTIVE_JOB_STATUSES]),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

/** Records a terminal status and its result metadata. */
export function finishJob(db: Database, id: string, result: JobResult): JobRow | undefined {
  return db
    .update(jobs)
    .set({
      status: result.status,
      finishedAt: result.finishedAt,
      exitCode: result.exitCode ?? null,
      errorCode: result.errorCode ?? null,
      errorMessage: result.errorMessage ?? null,
    })
    .where(eq(jobs.id, id))
    .returning()
    .get();
}

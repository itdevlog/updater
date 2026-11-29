import { count, inArray } from "drizzle-orm";

import type { Database } from "@/lib/db/client";
import { listJobs } from "@/lib/db/repositories/jobs";
import { jobs, servers, services, type JobRow } from "@/lib/db/schema";
import type { JobKind, JobStatus } from "@/lib/domain/job";
import type { JobListFilter, JobListPage } from "@/lib/jobs/types";

export interface JobBatchProgress {
  batchId: string;
  total: number;
  finished: number;
  failed: number;
  active: number;
}

export interface JobViewRow extends JobRow {
  serverName: string | null;
  serviceName: string | null;
  batchProgress: JobBatchProgress | null;
}

export interface JobsPageData {
  rows: JobViewRow[];
  total: number;
  /** Progress for `filter.batchId`, or null when no batch filter is active. */
  batchProgress: JobBatchProgress | null;
}

const FINISHED_STATUSES: ReadonlySet<JobStatus> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
]);

function emptyProgress(batchId: string): JobBatchProgress {
  return { batchId, total: 0, finished: 0, failed: 0, active: 0 };
}

function collectBatchProgress(
  db: Database,
  rows: readonly JobRow[],
  selectedBatchId?: string,
): Map<string, JobBatchProgress> {
  const batchIds = [
    ...new Set([
      ...rows.map((row) => row.batchId).filter((id): id is string => id !== null),
      ...(selectedBatchId === undefined ? [] : [selectedBatchId]),
    ]),
  ];
  const progress = new Map<string, JobBatchProgress>();

  if (batchIds.length === 0) {
    return progress;
  }

  const counts = db
    .select({ batchId: jobs.batchId, status: jobs.status, value: count() })
    .from(jobs)
    .where(inArray(jobs.batchId, batchIds))
    .groupBy(jobs.batchId, jobs.status)
    .all();

  for (const row of counts) {
    if (row.batchId === null) {
      continue;
    }

    const entry = progress.get(row.batchId) ?? emptyProgress(row.batchId);
    const value = Number(row.value);
    entry.total += value;
    if (FINISHED_STATUSES.has(row.status as JobStatus)) {
      entry.finished += value;
    }
    if (row.status === "failed") {
      entry.failed += value;
    }
    entry.active = entry.total - entry.finished;
    progress.set(row.batchId, entry);
  }

  return progress;
}

function collectLabels(
  db: Database,
  rows: readonly JobRow[],
): { serverNames: Map<string, string>; serviceNames: Map<string, string> } {
  const serverIds = [...new Set(rows.map((row) => row.serverId))];
  const serviceIds = [
    ...new Set(rows.map((row) => row.serviceId).filter((id): id is string => id !== null)),
  ];

  const serverNames = new Map<string, string>();
  if (serverIds.length > 0) {
    for (const row of db
      .select({ id: servers.id, name: servers.name })
      .from(servers)
      .where(inArray(servers.id, serverIds))
      .all()) {
      serverNames.set(row.id, row.name);
    }
  }

  const serviceNames = new Map<string, string>();
  if (serviceIds.length > 0) {
    for (const row of db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(inArray(services.id, serviceIds))
      .all()) {
      serviceNames.set(row.id, row.name);
    }
  }

  return { serverNames, serviceNames };
}

/**
 * Loads one page of jobs for the jobs UI, adding display labels and batch
 * progress without issuing one query per row.
 */
export async function getJobsPageData(
  db: Database,
  filter: JobListFilter = {},
  page: JobListPage = {},
): Promise<JobsPageData> {
  const { rows, total } = listJobs(db, filter, page);
  const { serverNames, serviceNames } = collectLabels(db, rows);
  const progressByBatch = collectBatchProgress(db, rows, filter.batchId);
  const selectedBatch =
    filter.batchId === undefined
      ? null
      : (progressByBatch.get(filter.batchId) ?? emptyProgress(filter.batchId));

  return {
    rows: rows.map((row) => ({
      ...row,
      serverName: serverNames.get(row.serverId) ?? null,
      serviceName: row.serviceId === null ? null : (serviceNames.get(row.serviceId) ?? null),
      batchProgress: row.batchId === null ? null : (progressByBatch.get(row.batchId) ?? null),
    })),
    total,
    batchProgress: selectedBatch,
  };
}

export type { JobKind, JobListFilter, JobListPage, JobStatus };

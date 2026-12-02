import { inArray } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import {
  listBatchItems,
  listJobs,
  type BatchOutcome,
  type JobListFilter,
  type JobPageRequest,
} from "@/lib/db/repositories/jobs";
import { services, servers } from "@/lib/db/schema";
import type { JobResult, JobResultItem } from "@/lib/domain/job";
import { batchResultsNeedAttention } from "@/lib/jobs/result-summary";
import { toJobDto, type JobDto } from "@/lib/jobs/serialize";

export interface JobViewRow extends JobDto {
  serverName: string | null;
  serviceName: string | null;
}

export interface BatchItemOutcomeView {
  serviceId: string;
  outcome: BatchOutcome;
  jobId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface JobsPageData {
  rows: JobViewRow[];
  total: number;
  /** Whole-batch job status counts and per-item results, independent of the page. */
  batchCounts?: Record<string, number>;
  batchItems?: JobResultItem[];
  /** Persisted bulk-request outcomes, including skipped/unsupported/failed rows. */
  batchOutcomeCounts?: Record<BatchOutcome, number>;
  batchItemOutcomes?: BatchItemOutcomeView[];
  batchHasWarnings?: boolean;
}

/** Polling is only useful while the filtered batch still has queued/running jobs. */
export function batchProgressShouldPoll(
  batchId: string | undefined,
  statuses: readonly string[],
): boolean {
  return (
    batchId !== undefined &&
    batchId.length > 0 &&
    statuses.some((status) => status === "queued" || status === "running")
  );
}

/**
 * Server-rendered jobs page data. Pagination and the stable `createdAt, id`
 * tie-breaker live in the repository; this view only adds display names.
 */
export async function getJobsPageData(
  db: Database,
  filter: JobListFilter,
  page: JobPageRequest,
): Promise<JobsPageData> {
  const result = listJobs(db, filter, page);
  const serverIds = [...new Set(result.rows.map((row) => row.serverId))];
  const serviceIds = [
    ...new Set(
      result.rows
        .map((row) => row.serviceId)
        .filter((id): id is string => id !== null && id !== undefined),
    ),
  ];

  const serverNames = new Map(
    serverIds.length === 0
      ? []
      : db
          .select({ id: servers.id, name: servers.name })
          .from(servers)
          .where(inArray(servers.id, serverIds))
          .all()
          .map((row) => [row.id, row.name] as const),
  );
  const serviceNames = new Map(
    serviceIds.length === 0
      ? []
      : db
          .select({ id: services.id, name: services.name })
          .from(services)
          .where(inArray(services.id, serviceIds))
          .all()
          .map((row) => [row.id, row.name] as const),
  );

  const batch = filter.batchId === undefined ? undefined : summarizeBatch(db, filter.batchId);

  return {
    rows: result.rows.map((row) => ({
      ...toJobDto(row),
      serverName: serverNames.get(row.serverId) ?? null,
      serviceName: row.serviceId === null ? null : (serviceNames.get(row.serviceId) ?? null),
    })),
    total: result.total,
    ...(batch === undefined ? {} : batch),
  };
}

/**
 * Reads every job in a batch, not only the first summary page. Bulk is capped
 * at 100 items, but a server-wide update action can legitimately span more.
 */
function listAllBatchRows(db: Database, batchId: string): ReturnType<typeof listJobs>["rows"] {
  const rows: ReturnType<typeof listJobs>["rows"] = [];
  let page = 1;

  while (true) {
    const result = listJobs(db, { batchId }, { page, pageSize: 100 });
    rows.push(...result.rows);
    if (rows.length >= result.total || result.rows.length === 0) {
      return rows;
    }
    page += 1;
  }
}

function summarizeBatch(
  db: Database,
  batchId: string,
): {
  batchCounts: Record<string, number>;
  batchItems: JobResultItem[];
  batchOutcomeCounts?: Record<BatchOutcome, number>;
  batchItemOutcomes?: BatchItemOutcomeView[];
  batchHasWarnings: boolean;
} {
  const rows = listAllBatchRows(db, batchId);
  const counts: Record<string, number> = {};
  const items: JobResultItem[] = [];
  const results: Array<JobResult | null> = [];

  for (const row of rows) {
    counts[row.status] = (counts[row.status] ?? 0) + 1;
    const result = toJobDto(row).result;
    results.push(result);
    if (result?.items !== undefined) {
      items.push(...result.items);
    }
  }

  const ledger = listBatchItems(db, batchId);
  const ledgerSummary =
    ledger.length === 0
      ? {}
      : {
          batchOutcomeCounts: countBatchOutcomes(ledger),
          batchItemOutcomes: ledger.map((entry) => ({
            serviceId: entry.serviceId,
            outcome: entry.outcome,
            jobId: entry.jobId,
            errorCode: entry.errorCode,
            errorMessage: entry.errorMessage,
          })),
        };

  return {
    batchCounts: counts,
    batchItems: items,
    ...ledgerSummary,
    batchHasWarnings: batchResultsNeedAttention(results) || ledgerHasWarnings(ledger),
  };
}

function countBatchOutcomes(
  ledger: ReadonlyArray<{ outcome: BatchOutcome }>,
): Record<BatchOutcome, number> {
  const counts: Record<BatchOutcome, number> = {
    created: 0,
    skipped: 0,
    unsupported: 0,
    failed: 0,
  };

  for (const entry of ledger) {
    counts[entry.outcome] += 1;
  }

  return counts;
}

function ledgerHasWarnings(
  ledger: ReadonlyArray<{ outcome: BatchOutcome; errorCode: string | null }>,
): boolean {
  return ledger.some(
    (entry) =>
      entry.outcome === "unsupported" ||
      entry.outcome === "failed" ||
      (entry.errorCode !== null && entry.outcome !== "created"),
  );
}

import { asc, inArray, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { listServers } from "@/lib/db/repositories/servers";
import { jobs as jobsTable, services as servicesTable } from "@/lib/db/schema";
import { toJobDto, type JobDto } from "@/lib/jobs/serialize";
import { toServerDto } from "@/lib/servers/serialize";
import type { ServerDto } from "@/lib/servers/types";
import { getJobsPageData, type JobViewRow } from "./jobs";

export const RECENT_JOBS_LIMIT = 10;

export interface OverviewCounts {
  servers: number;
  serversOnline: number;
  serversOffline: number;
  serversUnknown: number;
  services: number;
  updates: number;
  /** Services that have never been checked or whose last result is unknown. */
  unknown: number;
  upToDate: number;
  errors: number;
  activeJobs: number;
}

export interface OverviewData {
  servers: ServerDto[];
  counts: OverviewCounts;
  updates: number;
  unknown: number;
  activeJobs: JobDto[];
  recentJobs: JobViewRow[];
  /** Most recent check attempt across all servers. */
  lastCheck: number | null;
  /** Most recent fully successful server-wide check across all servers. */
  lastSuccessfulCheck: number | null;
  now: number;
}

/**
 * Server-rendered overview. Update availability and `unknown` are counted
 * separately: a service that was never checked is never presented as
 * "no updates". Active jobs and the recent feed are independent of pagination.
 */
export async function getOverviewData(db: Database, now: number): Promise<OverviewData> {
  const serverRows = listServers(db);
  const servers = serverRows.map(toServerDto);
  const serviceStats = db
    .select({
      status: servicesTable.status,
      updateAvailable: servicesTable.updateAvailable,
      count: sql<number>`count(*)`,
    })
    .from(servicesTable)
    .groupBy(servicesTable.status, servicesTable.updateAvailable)
    .all();
  const activeJobs = db
    .select()
    .from(jobsTable)
    .where(inArray(jobsTable.status, ["queued", "running"]))
    .orderBy(asc(jobsTable.createdAt), asc(jobsTable.id))
    .all()
    .map(toJobDto);
  const recent = await getJobsPageData(db, {}, { page: 1, pageSize: 50 });

  let servicesTotal = 0;
  let updates = 0;
  let unknown = 0;
  let upToDate = 0;
  let errors = 0;

  for (const row of serviceStats) {
    const count = Number(row.count);
    servicesTotal += count;

    if (row.updateAvailable || row.status === "update_available") {
      updates += count;
    } else if (row.status === "unknown") {
      unknown += count;
    } else if (row.status === "ok") {
      upToDate += count;
    } else if (row.status === "error") {
      errors += count;
    }
  }

  const serversOnline = serverRows.filter((server) => server.status === "online").length;
  const serversOffline = serverRows.filter((server) => server.status === "offline").length;

  return {
    servers,
    counts: {
      servers: servers.length,
      serversOnline,
      serversOffline,
      serversUnknown: servers.length - serversOnline - serversOffline,
      services: servicesTotal,
      updates,
      unknown,
      upToDate,
      errors,
      activeJobs: activeJobs.length,
    },
    updates,
    unknown,
    activeJobs,
    recentJobs: recent.rows.slice(0, RECENT_JOBS_LIMIT),
    lastCheck: maxTimestamp(serverRows.map((server) => server.lastCheckAt)),
    lastSuccessfulCheck: maxTimestamp(serverRows.map((server) => server.lastSuccessfulCheckAt)),
    now,
  };
}

function maxTimestamp(values: Array<number | null>): number | null {
  let result: number | null = null;

  for (const value of values) {
    if (value !== null && (result === null || value > result)) {
      result = value;
    }
  }

  return result;
}

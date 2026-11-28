import { count, eq, inArray } from "drizzle-orm";

import type { Database } from "@/lib/db/client";
import { listServers } from "@/lib/db/repositories/servers";
import { jobs, services, type ServerRow } from "@/lib/db/schema";
import { ACTIVE_JOB_STATUSES } from "@/lib/domain/job";
import { getJobsPageData, type JobViewRow } from "@/lib/views/jobs";

export const RECENT_JOBS_LIMIT = 8;

export interface OverviewData {
  servers: ServerRow[];
  online: number;
  offline: number;
  unknown: number;
  /** Services whose latest check found an available update. */
  updates: number;
  /** Jobs that are queued or running right now. */
  activeJobs: number;
  recentJobs: JobViewRow[];
  /** Most recent check across all servers, or null when none has run. */
  lastCheck: number | null;
}

function latestCheck(servers: readonly ServerRow[], now: number): number | null {
  let latest: number | null = null;

  for (const server of servers) {
    for (const timestamp of [server.lastCheckAt, server.lastAptCheckAt]) {
      if (timestamp === null || timestamp > now) {
        continue;
      }
      if (latest === null || timestamp > latest) {
        latest = timestamp;
      }
    }
  }

  return latest;
}

/**
 * Aggregates the overview dashboard from the existing rows: server status
 * counts, update markers, active jobs and recent job history. No extra
 * denormalized counters are kept, so the page always reflects the database.
 */
export async function getOverviewData(db: Database, now = Date.now()): Promise<OverviewData> {
  const servers = listServers(db);

  let online = 0;
  let offline = 0;
  let unknown = 0;
  for (const server of servers) {
    if (server.status === "online") {
      online += 1;
    } else if (server.status === "offline") {
      offline += 1;
    } else {
      unknown += 1;
    }
  }

  const updatesRow = db
    .select({ value: count() })
    .from(services)
    .where(eq(services.updateAvailable, true))
    .get();
  const activeJobsRow = db
    .select({ value: count() })
    .from(jobs)
    .where(inArray(jobs.status, [...ACTIVE_JOB_STATUSES]))
    .get();
  const recent = await getJobsPageData(db, {}, { limit: RECENT_JOBS_LIMIT, offset: 0 });

  return {
    servers,
    online,
    offline,
    unknown,
    updates: Number(updatesRow?.value ?? 0),
    activeJobs: Number(activeJobsRow?.value ?? 0),
    recentJobs: recent.rows,
    lastCheck: latestCheck(servers, now),
  };
}

/** Re-exported so the page and components share one job row type. */
export type { JobViewRow };

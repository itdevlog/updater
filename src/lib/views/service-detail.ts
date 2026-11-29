import type { Database } from "@/lib/db/client";
import { listServiceChecks, type ServiceCheck } from "@/lib/db/repositories/checks";
import { listJobs } from "@/lib/db/repositories/jobs";
import { getServiceRow } from "@/lib/db/repositories/services";
import type { JobRow } from "@/lib/db/schema";
import { hydrateService, type Service } from "@/lib/domain/service";

const CHECK_LIMIT = 50;
const JOB_LIMIT = 50;

export interface ServiceDetail {
  service: Service;
  /** Stored check history, newest first. */
  checks: ServiceCheck[];
  /** Most recent jobs for this service, newest first. */
  jobs: JobRow[];
}

/**
 * Loads the service card, its check history and its recent jobs. Returns null
 * when the service does not exist so the page can render `notFound()`.
 */
export async function getServiceDetail(db: Database, id: string): Promise<ServiceDetail | null> {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    return null;
  }

  return {
    service: hydrateService(row),
    checks: listServiceChecks(db, id, CHECK_LIMIT),
    jobs: listJobs(db, { serviceId: id }, { limit: JOB_LIMIT, offset: 0 }).rows,
  };
}

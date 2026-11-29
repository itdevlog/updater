import type { Database } from "@/lib/db/client";
import { listJobs } from "@/lib/db/repositories/jobs";
import { listPackageUpdates } from "@/lib/db/repositories/packages";
import { getServer, type ServerRow } from "@/lib/db/repositories/servers";
import { listServicesByServer } from "@/lib/db/repositories/services";
import type { JobRow, PackageUpdateRow } from "@/lib/db/schema";
import type { Service } from "@/lib/domain/service";

const HISTORY_LIMIT = 50;

export interface ServerDetail {
  server: ServerRow;
  /** Services owned by the administrator: enabled, disabled, ignored and missing. */
  services: Service[];
  /** Latest stored apt update snapshot, sorted by package name. */
  packages: PackageUpdateRow[];
  /** Discovered services that have not been enabled or ignored yet. */
  found: Service[];
  /** Most recent jobs for this server, newest first. */
  jobs: JobRow[];
  fingerprint: string | null;
}

/**
 * Loads everything the server detail page needs in one place. Services and
 * discovered candidates are two halves of the same server-owned list, so a
 * single query is partitioned instead of issuing overlapping queries.
 */
export async function getServerDetail(
  db: Database,
  serverId: string,
): Promise<ServerDetail | null> {
  const server = getServer(db, serverId);
  if (server === undefined) {
    return null;
  }

  const allServices = listServicesByServer(db, serverId);
  const packages = listPackageUpdates(db, serverId);
  const jobs = listJobs(db, { serverId }, { limit: HISTORY_LIMIT, offset: 0 }).rows;

  return {
    server,
    services: allServices.filter((service) => service.state !== "discovered"),
    packages,
    found: allServices.filter((service) => service.state === "discovered"),
    jobs,
    fingerprint: server.hostKeyFingerprint,
  };
}

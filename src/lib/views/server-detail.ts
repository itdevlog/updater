import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { getServer } from "@/lib/db/repositories/servers";
import { listJobs } from "@/lib/db/repositories/jobs";
import { listPackageUpdates } from "@/lib/db/repositories/packages";
import {
  jobs as jobsTable,
  services as servicesTable,
  type PackageUpdateRow,
} from "@/lib/db/schema";
import type { ServerDto } from "@/lib/servers/types";
import { toServerDto } from "@/lib/servers/serialize";
import {
  isServiceState,
  isServiceStatus,
  isServiceType,
  type ServiceState,
  type ServiceStatus,
  type ServiceType,
} from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import { toJobDto, type JobDto } from "@/lib/jobs/serialize";
import {
  classifyFoundState,
  deriveHostKeyState,
  freshnessFor,
  parseServerDetailQuery,
  summarizeScanCoverage,
  type DataFreshness,
  type FoundState,
  type HostKeyView,
  type ScanCoverageView,
  type ServerDetailQuery,
  type ServerServicesQuery,
} from "./server-detail-state";

export * from "./server-detail-state";

export interface ServiceListRow {
  id: string;
  serverId: string;
  type: ServiceType;
  name: string;
  identifier: string;
  path: string | null;
  state: ServiceState;
  previousState: string | null;
  status: ServiceStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  updateAvailable: boolean;
  lastCheckedAt: number | null;
  lastAppliedAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  /** Populated by the global `/services` view; server detail leaves them unset. */
  serverName?: string;
  serverTags?: string[];
  lastSuccessfulCheckAt?: number | null;
}

export interface ServerServicesPage {
  services: ServiceListRow[];
  servicesTotal: number;
  servicesRegistryTotal: number;
}

export interface ServerDetail {
  server: ServerDto;
  fingerprint: string | null;
  hostKey: HostKeyView;
  services: ServiceListRow[];
  servicesTotal: number;
  servicesRegistryTotal: number;
  found: ServiceListRow[];
  foundTotal: number;
  foundRegistryTotal: number;
  foundState: FoundState;
  packages: PackageUpdateRow[];
  packagesRegistryTotal: number;
  packagesCheckedAt: number | null;
  packagesFreshness: DataFreshness;
  lastAptCheckAt: number | null;
  rebootRequired: boolean;
  jobs: JobDto[];
  jobsTotal: number;
  jobsRegistryTotal: number;
  activeJobs: JobDto[];
  scan: ScanCoverageView;
  query: ServerDetailQuery;
  now: number;
}

/**
 * Server-side services list with filtering, stable tie-breaking and the
 * mandatory 50/100 page sizes. The tie-breaker is always the unique id.
 */
export function listServerServicesPage(
  db: Database,
  serverId: string,
  query: ServerServicesQuery,
): ServerServicesPage {
  const conditions = [eq(servicesTable.serverId, serverId)];

  if (query.state !== "all") {
    conditions.push(eq(servicesTable.state, query.state));
  }
  if (query.type !== "all") {
    conditions.push(eq(servicesTable.type, query.type));
  }

  const where = and(...conditions);
  const servicesTotal = countRows(db, where);
  const servicesRegistryTotal = countRows(db, eq(servicesTable.serverId, serverId));
  const rows = db
    .select()
    .from(servicesTable)
    .where(where)
    .orderBy(...orderBy(query))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)
    .all();

  return {
    services: rows.map(toServiceListRow),
    servicesTotal,
    servicesRegistryTotal,
  };
}

/**
 * Complete server detail data for one tab. Only the visible table is paginated;
 * counts and scan coverage stay independent of the current page.
 */
export async function getServerDetail(
  db: Database,
  serverId: string,
  query: Partial<ServerDetailQuery> = {},
): Promise<ServerDetail> {
  const normalized = parseServerDetailQuery(query);
  const now = Date.now();
  const row = getServer(db, serverId);

  if (row === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${serverId} not found`);
  }

  const services = listServerServicesPage(
    db,
    serverId,
    toServicesQuery(normalized, normalized.tab === "services" ? normalized.page : 1),
  );
  const found = listServerServicesPage(db, serverId, {
    ...toServicesQuery(normalized, normalized.tab === "found" ? normalized.page : 1),
    state: "discovered",
  });
  const foundRegistry = listServerServicesPage(db, serverId, {
    state: "discovered",
    type: "all",
    sort: "name",
    order: "asc",
    page: 1,
    pageSize: 50,
  });
  const jobFilter = {
    serverId,
    ...(normalized.jobStatus === "all" ? {} : { status: normalized.jobStatus }),
    ...(normalized.jobKind === "all" ? {} : { kind: normalized.jobKind }),
  };
  const jobPage = listJobs(db, jobFilter, {
    page: normalized.tab === "history" ? normalized.page : 1,
    pageSize: normalized.pageSize,
  });
  const jobsRegistryTotal = listJobs(db, { serverId }, { page: 1, pageSize: 50 }).total;
  const activeJobRows = db
    .select()
    .from(jobsTable)
    .where(and(eq(jobsTable.serverId, serverId), inArray(jobsTable.status, ["queued", "running"])))
    .orderBy(asc(jobsTable.createdAt), asc(jobsTable.id))
    .all();
  const scan = latestScanCoverage(db, serverId);
  const mismatch = latestMismatchJob(db, serverId);
  const packages = listPackageUpdates(db, serverId);

  return {
    server: toServerDto(row),
    fingerprint: row.hostKeyFingerprint,
    hostKey: deriveHostKeyState({
      fingerprint: row.hostKeyFingerprint,
      mismatchJob: mismatch,
      lastError: row.lastError,
      lastSeenAt: row.lastSeenAt,
    }),
    services: services.services,
    servicesTotal: services.servicesTotal,
    servicesRegistryTotal: services.servicesRegistryTotal,
    found: found.services,
    foundTotal: found.servicesTotal,
    foundRegistryTotal: foundRegistry.servicesTotal,
    foundState: classifyFoundState(foundRegistry.servicesTotal, scan.coverage),
    packages,
    packagesRegistryTotal: packages.length,
    packagesCheckedAt: row.packagesCheckedAt,
    packagesFreshness: freshnessFor(row.packagesCheckedAt, now),
    lastAptCheckAt: row.lastAptCheckAt,
    rebootRequired: row.rebootRequired,
    jobs: jobPage.rows.map(toJobDto),
    jobsTotal: jobPage.total,
    jobsRegistryTotal,
    activeJobs: activeJobRows.map(toJobDto),
    scan: scan.coverage,
    query: normalized,
    now,
  };
}

function toServicesQuery(query: ServerDetailQuery, page: number): ServerServicesQuery {
  return {
    state: query.state,
    type: query.type,
    sort: query.sort,
    order: query.order,
    page,
    pageSize: query.pageSize,
  };
}

export function toServiceListRow(row: typeof servicesTable.$inferSelect): ServiceListRow {
  if (!isServiceType(row.type)) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `CONFIG_INVALID: unknown stored service type "${row.type}" for ${row.id}`,
    );
  }
  if (!isServiceState(row.state)) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Invalid stored service state "${row.state}" for ${row.id}`,
    );
  }
  if (!isServiceStatus(row.status)) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Invalid stored service status "${row.status}" for ${row.id}`,
    );
  }

  return {
    id: row.id,
    serverId: row.serverId,
    type: row.type,
    name: row.name,
    identifier: row.identifier,
    path: row.path,
    state: row.state,
    previousState: row.previousState,
    status: row.status,
    currentVersion: row.currentVersion,
    availableVersion: row.availableVersion,
    updateAvailable: row.updateAvailable,
    lastCheckedAt: row.lastCheckedAt,
    lastAppliedAt: row.lastAppliedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function orderBy(query: ServerServicesQuery) {
  const direction = query.order === "desc" ? desc : asc;
  const tieBreak = [asc(servicesTable.name), asc(servicesTable.id)];

  switch (query.sort) {
    case "state":
      return [direction(servicesTable.state), ...tieBreak];
    case "status":
      return [direction(servicesTable.status), ...tieBreak];
    case "checked":
      return [direction(servicesTable.lastCheckedAt), ...tieBreak];
    case "updated":
      return [direction(servicesTable.updatedAt), ...tieBreak];
    default:
      return [direction(servicesTable.name), asc(servicesTable.id)];
  }
}

function countRows(db: Database, where: ReturnType<typeof eq> | ReturnType<typeof and>): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(servicesTable)
    .where(where)
    .get();

  return Number(row?.count ?? 0);
}

function latestScanCoverage(db: Database, serverId: string): { coverage: ScanCoverageView } {
  const rows = listJobs(db, { serverId, kind: "scan" }, { page: 1, pageSize: 100 }).rows;

  for (const row of rows) {
    const result = toJobDto(row).result;
    if (result !== null && result.coverage !== undefined) {
      return {
        coverage: summarizeScanCoverage(result, {
          id: row.id,
          createdAt: row.createdAt,
          finishedAt: row.finishedAt,
        }),
      };
    }
  }

  return { coverage: summarizeScanCoverage(undefined, null) };
}

function latestMismatchJob(
  db: Database,
  serverId: string,
): { id: string; detectedAt: number } | null {
  const row = db
    .select()
    .from(jobsTable)
    .where(and(eq(jobsTable.serverId, serverId), eq(jobsTable.errorCode, "HOST_KEY_MISMATCH")))
    .orderBy(desc(jobsTable.createdAt), desc(jobsTable.id))
    .limit(1)
    .get();

  if (row === undefined) {
    return null;
  }

  return {
    id: row.id,
    detectedAt: row.finishedAt ?? row.startedAt ?? row.createdAt,
  };
}

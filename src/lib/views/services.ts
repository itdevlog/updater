import { and, asc, desc, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { listServers } from "@/lib/db/repositories/servers";
import {
  serviceChecks as checksTable,
  services as servicesTable,
  servers as serversTable,
} from "@/lib/db/schema";
import type { ServiceStatus } from "@/lib/domain/types";
import { toServiceListRow, type ServiceListRow } from "./server-detail";
import {
  parseServicesPageQuery,
  type ServicesPageQuery,
  type ServicesUpdateFilter,
} from "./services-state";

export * from "./services-state";

export interface ServicesPageCheck {
  status: ServiceStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  updateAvailable: boolean;
  lastCheckedAt: number | null;
  lastSuccessfulCheckAt: number | null;
}

export interface ServicesPageRow extends ServiceListRow {
  serverName: string;
  serverTags: string[];
  lastSuccessfulCheckAt: number | null;
  check: ServicesPageCheck;
}

export interface ServicesPageData {
  rows: ServicesPageRow[];
  /** Rows matching the active filters. */
  total: number;
  /** Rows in the whole registry before filtering. */
  registryTotal: number;
  query: ServicesPageQuery;
}

/**
 * Global server-rendered services list. Every filter, the stable sort and the
 * 50/100 page size are applied in SQL; the unique service id is always the
 * final tie-breaker so Back/Forward and repeated requests return equal rows.
 */
export async function getServicesPageData(
  db: Database,
  input: Partial<ServicesPageQuery> = {},
): Promise<ServicesPageData> {
  const query = parseServicesPageQuery(input);
  const conditions = [];

  if (query.serverId !== undefined) {
    conditions.push(eq(servicesTable.serverId, query.serverId));
  }
  if (query.tag !== undefined) {
    const serverIds = listServers(db)
      .filter((server) => parseTags(server.tags).includes(query.tag as string))
      .map((server) => server.id);

    if (serverIds.length === 0) {
      return {
        rows: [],
        total: 0,
        registryTotal: countRegistry(db),
        query,
      };
    }
    conditions.push(inArray(serversTable.id, serverIds));
  }
  if (query.type !== "all") {
    conditions.push(eq(servicesTable.type, query.type));
  }
  if (query.state !== "all") {
    conditions.push(eq(servicesTable.state, query.state));
  }
  const updateCondition = updateStatusCondition(query.updateStatus);
  if (updateCondition !== undefined) {
    conditions.push(updateCondition);
  }
  if (query.search !== undefined) {
    const term = query.search;
    conditions.push(
      or(
        sql`instr(casefold(${servicesTable.name}), casefold(${term})) > 0`,
        sql`instr(casefold(${servicesTable.identifier}), casefold(${term})) > 0`,
        sql`instr(casefold(coalesce(${servicesTable.path}, '')), casefold(${term})) > 0`,
        sql`instr(casefold(${serversTable.name}), casefold(${term})) > 0`,
      ),
    );
  }

  const where = conditions.length === 0 ? undefined : and(...conditions);
  const totalRow = db
    .select({ count: sql<number>`count(*)` })
    .from(servicesTable)
    .innerJoin(serversTable, eq(servicesTable.serverId, serversTable.id))
    .where(where)
    .get();
  const rawRows = db
    .select({
      ...getTableColumns(servicesTable),
      serverName: serversTable.name,
      serverTags: serversTable.tags,
    })
    .from(servicesTable)
    .innerJoin(serversTable, eq(servicesTable.serverId, serversTable.id))
    .where(where)
    .orderBy(...orderBy(query))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)
    .all();
  const successfulChecks = latestSuccessfulChecks(
    db,
    rawRows.map((row) => row.id),
  );

  return {
    rows: rawRows.map((row) => {
      const base = toServiceListRow(row);
      const lastSuccessfulCheckAt = successfulChecks.get(base.id) ?? null;

      return {
        ...base,
        serverName: row.serverName,
        serverTags: parseTags(row.serverTags),
        lastSuccessfulCheckAt,
        check: {
          status: base.status,
          currentVersion: base.currentVersion,
          availableVersion: base.availableVersion,
          updateAvailable: base.updateAvailable,
          lastCheckedAt: base.lastCheckedAt,
          lastSuccessfulCheckAt,
        },
      };
    }),
    total: Number(totalRow?.count ?? 0),
    registryTotal: countRegistry(db),
    query,
  };
}

function updateStatusCondition(filter: ServicesUpdateFilter) {
  switch (filter) {
    case "update_available":
      return or(
        eq(servicesTable.updateAvailable, true),
        eq(servicesTable.status, "update_available"),
      );
    case "ok":
      return and(eq(servicesTable.status, "ok"), eq(servicesTable.updateAvailable, false));
    case "unknown":
      return eq(servicesTable.status, "unknown");
    case "error":
      return eq(servicesTable.status, "error");
    default:
      return undefined;
  }
}

function orderBy(query: ServicesPageQuery) {
  const direction = query.order === "desc" ? desc : asc;
  const tieBreak = [asc(servicesTable.name), asc(servicesTable.id)];

  switch (query.sort) {
    case "service":
      return [direction(servicesTable.name), asc(serversTable.name), asc(servicesTable.id)];
    case "type":
      return [direction(servicesTable.type), ...tieBreak];
    case "status":
      return [direction(servicesTable.status), ...tieBreak];
    case "checked":
      return [direction(servicesTable.lastCheckedAt), ...tieBreak];
    case "updated":
      return [direction(servicesTable.updatedAt), ...tieBreak];
    default:
      return [direction(serversTable.name), asc(servicesTable.name), asc(servicesTable.id)];
  }
}

function latestSuccessfulChecks(db: Database, serviceIds: string[]): Map<string, number> {
  if (serviceIds.length === 0) {
    return new Map();
  }

  const rows = db
    .select({
      serviceId: checksTable.serviceId,
      checkedAt: sql<number | null>`max(${checksTable.checkedAt})`,
    })
    .from(checksTable)
    .where(
      and(
        inArray(checksTable.serviceId, serviceIds),
        inArray(checksTable.status, ["ok", "update_available"]),
      ),
    )
    .groupBy(checksTable.serviceId)
    .all();

  return new Map(
    rows.flatMap((row) =>
      row.checkedAt === null ? [] : [[row.serviceId, Number(row.checkedAt)] as const],
    ),
  );
}

function countRegistry(db: Database): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(servicesTable)
    .get();

  return Number(row?.count ?? 0);
}

function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);

    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

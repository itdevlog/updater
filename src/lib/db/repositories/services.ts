import { and, asc, eq, inArray } from "drizzle-orm";

import { hydrateService, type Service } from "@/lib/domain/service";
import { parseServiceConfig, type ServiceConfig } from "@/lib/domain/service-config";
import type { CheckResult, ServiceCandidate, ServiceState, ServiceType } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";

import type { Database } from "../client";
import { serviceChecks, services, type ServiceRow } from "../schema";
import { checkResultDetails } from "./checks";

export interface ServiceFilter {
  state?: ServiceState | ServiceState[];
  type?: ServiceType;
}

export interface ServiceKey {
  type: ServiceType;
  identifier: string;
}

const MISSING_CANDIDATE_STATES: readonly ServiceState[] = ["discovered", "enabled", "disabled"];
const USER_OWNED_STATES: readonly ServiceState[] = ["enabled", "disabled", "ignored"];

function serviceKey(type: string, identifier: string): string {
  return `${type}\u0000${identifier}`;
}

function requireServiceType(value: string): ServiceType {
  switch (value) {
    case "compose":
    case "git":
    case "systemd":
    case "container":
      return value;
    default:
      throw new UpdaterError("INTERNAL", `Service has unknown type "${value}"`);
  }
}

export function getServiceRow(db: Database, id: string): ServiceRow | undefined {
  return db.select().from(services).where(eq(services.id, id)).get();
}

export function getService(db: Database, id: string): Service {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service "${id}" not found`);
  }

  return hydrateService(row);
}

export function listServicesByServer(
  db: Database,
  serverId: string,
  filter: ServiceFilter = {},
): Service[] {
  const conditions = [eq(services.serverId, serverId)];

  if (filter.state !== undefined) {
    conditions.push(
      Array.isArray(filter.state)
        ? inArray(services.state, filter.state)
        : eq(services.state, filter.state),
    );
  }
  if (filter.type !== undefined) {
    conditions.push(eq(services.type, filter.type));
  }

  return db
    .select()
    .from(services)
    .where(and(...conditions))
    .orderBy(asc(services.name), asc(services.id))
    .all()
    .map(hydrateService);
}

/**
 * Inserts a newly discovered service or refreshes an existing one.
 *
 * User-owned states (`enabled`, `disabled`, `ignored`) keep their name and
 * config; only the path is refreshed when discovery later finds the service
 * elsewhere. Services that disappeared and came back become `discovered`
 * again. Existing `discovered` services get both path and config refreshed.
 */
export function upsertDiscoveredService(
  db: Database,
  serverId: string,
  candidate: ServiceCandidate,
  now: number,
): { service: Service; created: boolean } {
  const config = parseServiceConfig(candidate.type, candidate.config);
  const existing = db
    .select()
    .from(services)
    .where(
      and(
        eq(services.serverId, serverId),
        eq(services.type, candidate.type),
        eq(services.identifier, candidate.identifier),
      ),
    )
    .get();

  if (existing === undefined) {
    const created = db
      .insert(services)
      .values({
        serverId,
        type: candidate.type,
        name: candidate.name,
        identifier: candidate.identifier,
        path: candidate.path,
        config: JSON.stringify(config),
        state: "discovered",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    if (created === undefined) {
      throw new UpdaterError("INTERNAL", "Failed to create service");
    }

    return { service: hydrateService(created), created: true };
  }

  const userOwned = USER_OWNED_STATES.includes(existing.state as ServiceState);
  const values: Partial<typeof services.$inferInsert> = {
    path: candidate.path,
    updatedAt: now,
  };

  if (!userOwned) {
    values.config = JSON.stringify(config);
    if (existing.state === "missing") {
      values.state = "discovered";
    }
  }

  const updated = db
    .update(services)
    .set(values)
    .where(eq(services.id, existing.id))
    .returning()
    .get();

  if (updated === undefined) {
    throw new UpdaterError("INTERNAL", `Failed to update service "${existing.id}"`);
  }

  return { service: hydrateService(updated), created: false };
}

/**
 * Marks services that were not seen by the latest scan as `missing`. Ignored
 * services stay ignored; already-missing services are left untouched. When
 * `types` is supplied, only services of those types are considered, which lets
 * persistence skip types whose discovery step failed.
 */
export function markMissingServices(
  db: Database,
  serverId: string,
  seen: Iterable<ServiceKey>,
  now: number,
  types?: readonly ServiceType[],
): number {
  const seenKeys = new Set<string>();
  for (const item of seen) {
    seenKeys.add(serviceKey(item.type, item.identifier));
  }
  const scannedTypes = types === undefined ? null : new Set<string>(types);

  return db.transaction((tx) => {
    const rows = tx.select().from(services).where(eq(services.serverId, serverId)).all();
    let marked = 0;

    for (const row of rows) {
      if (!MISSING_CANDIDATE_STATES.includes(row.state as ServiceState)) {
        continue;
      }
      if (scannedTypes !== null && !scannedTypes.has(row.type)) {
        continue;
      }
      if (seenKeys.has(serviceKey(row.type, row.identifier))) {
        continue;
      }

      const result = tx
        .update(services)
        .set({ state: "missing", updatedAt: now })
        .where(and(eq(services.id, row.id), inArray(services.state, MISSING_CANDIDATE_STATES)))
        .run();
      marked += result.changes;
    }

    return marked;
  });
}

/**
 * Replaces a service's config after validating it against the service's own
 * type. A config for a different type is rejected with `CONFIG_INVALID`.
 */
export function updateServiceConfig(db: Database, id: string, config: ServiceConfig): Service {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service "${id}" not found`);
  }

  const parsed = parseServiceConfig(requireServiceType(row.type), config);
  const updated = db
    .update(services)
    .set({ config: JSON.stringify(parsed), updatedAt: Date.now() })
    .where(eq(services.id, id))
    .returning()
    .get();

  if (updated === undefined) {
    throw new UpdaterError("INTERNAL", `Failed to update service "${id}"`);
  }

  return hydrateService(updated);
}

/** Renames a service; the identifier and config stay untouched. */
export function updateServiceName(db: Database, id: string, name: string): Service {
  const updated = db
    .update(services)
    .set({ name, updatedAt: Date.now() })
    .where(eq(services.id, id))
    .returning()
    .get();

  if (updated === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service "${id}" not found`);
  }

  return hydrateService(updated);
}

export function setServiceState(db: Database, id: string, state: ServiceState): Service {
  const updated = db
    .update(services)
    .set({ state, updatedAt: Date.now() })
    .where(eq(services.id, id))
    .returning()
    .get();

  if (updated === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service "${id}" not found`);
  }

  return hydrateService(updated);
}

/** Records a successful apply without touching the check/status fields. */
export function markServiceApplied(db: Database, id: string, appliedAt: number): Service {
  const updated = db
    .update(services)
    .set({ lastAppliedAt: appliedAt, updatedAt: appliedAt })
    .where(eq(services.id, id))
    .returning()
    .get();

  if (updated === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service "${id}" not found`);
  }

  return hydrateService(updated);
}

/**
 * Records a check result: updates the denormalized fields on `services` and
 * appends a row to `service_checks` atomically.
 */
export function updateServiceCheck(
  db: Database,
  serviceId: string,
  result: CheckResult,
  checkedAt: number,
): Service {
  const updated = db.transaction((tx) => {
    const row = tx
      .update(services)
      .set({
        status: result.status,
        currentVersion: result.currentVersion,
        availableVersion: result.availableVersion,
        updateAvailable: result.updateAvailable,
        lastCheckedAt: checkedAt,
        lastError: result.errorMessage ?? result.errorCode ?? null,
        updatedAt: checkedAt,
      })
      .where(eq(services.id, serviceId))
      .returning()
      .get();

    if (row === undefined) {
      throw new UpdaterError("NOT_FOUND", `Service "${serviceId}" not found`);
    }

    tx.insert(serviceChecks)
      .values({
        serviceId,
        checkedAt,
        status: result.status,
        currentVersion: result.currentVersion,
        availableVersion: result.availableVersion,
        details: JSON.stringify(checkResultDetails(result)),
      })
      .run();

    return row;
  });

  return hydrateService(updated);
}

/**
 * Deletes a service only when it is not enabled. Enabled services are guarded
 * by `SERVICE_ENABLED` so a UI action cannot remove an active service by
 * accident. Returns false when the service does not exist.
 */
export function deleteServiceIfNotEnabled(db: Database, id: string): boolean {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    return false;
  }
  if (row.state === "enabled") {
    throw new UpdaterError("SERVICE_ENABLED", `Service "${id}" is enabled and cannot be deleted`);
  }

  return db.delete(services).where(eq(services.id, id)).run().changes > 0;
}

export function listEnabledServices(db: Database, serverId: string): Service[] {
  return listServicesByServer(db, serverId, { state: "enabled" });
}

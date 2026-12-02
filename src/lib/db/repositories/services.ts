import { and, asc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "@/lib/db/client";
import { serviceChecks, services, type ServiceRow } from "@/lib/db/schema";
import { assertSafeAbsolutePath } from "@/lib/domain/command";
import { parseServiceConfig } from "@/lib/domain/service-config";
import {
  hydrateService,
  type Service,
  type ServiceCandidate,
  type ServiceOfType,
} from "@/lib/domain/service";
import {
  isServiceState,
  isServiceType,
  type CheckResult,
  type ServiceState,
  type ServiceStatus,
  type ServiceType,
} from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import { deleteBatchItemsForService } from "./jobs";
import { assertValidCheckStatus, serializeCheckDetails } from "./checks";

export type { Service, ServiceCandidate, ServiceRow };

export interface ServiceListFilter {
  state?: ServiceState | readonly ServiceState[];
  type?: ServiceType | readonly ServiceType[];
  status?: ServiceStatus | readonly ServiceStatus[];
}

type ServiceValues = Partial<typeof services.$inferInsert>;

export function getServiceRow(db: Database, id: string): ServiceRow | undefined {
  return db.select().from(services).where(eq(services.id, id)).get();
}

export function getService(db: Database, id: string): Service {
  return hydrateService(requireServiceRow(db, id));
}

export function listServicesByServer(
  db: Database,
  serverId: string,
  filter: ServiceListFilter = {},
): Service[] {
  const conditions = [eq(services.serverId, serverId)];

  const states = toArray(filter.state);
  if (states !== undefined) {
    if (states.length === 0) return [];
    conditions.push(inArray(services.state, states));
  }

  const types = toArray(filter.type);
  if (types !== undefined) {
    if (types.length === 0) return [];
    conditions.push(inArray(services.type, types));
  }

  const statuses = toArray(filter.status);
  if (statuses !== undefined) {
    if (statuses.length === 0) return [];
    conditions.push(inArray(services.status, statuses));
  }

  return db
    .select()
    .from(services)
    .where(and(...conditions))
    .orderBy(asc(services.name), asc(services.id))
    .all()
    .map(hydrateService);
}

export function listEnabledServices(db: Database, serverId: string): Service[] {
  return listServicesByServer(db, serverId, { state: "enabled" });
}

export function upsertDiscoveredService<C extends ServiceCandidate>(
  db: Database,
  serverId: string,
  candidate: C,
  now: number,
): { service: ServiceOfType<C["type"]>; created: boolean } {
  validateCandidateIdentity(candidate);

  return db.transaction((tx) => {
    const existing = tx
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
      const id = nanoid();
      tx.insert(services)
        .values({
          id,
          serverId,
          type: candidate.type,
          name: candidate.name,
          identifier: candidate.identifier,
          path: candidate.path,
          config: serializeCandidateConfig(candidate),
          state: "discovered",
          previousState: null,
          status: "unknown",
          createdAt: now,
          updatedAt: now,
        })
        .run();

      return {
        service: hydrateService(requireServiceRowIn(tx, id)) as ServiceOfType<C["type"]>,
        created: true,
      };
    }

    const values: ServiceValues = {};
    if (existing.path !== candidate.path) {
      values.path = candidate.path;
    }

    if (existing.state === "discovered") {
      const config = serializeCandidateConfig(candidate);
      if (existing.config !== config) {
        values.config = config;
      }
    } else if (existing.state === "missing") {
      const restored = restoreState(existing.previousState);
      values.state = restored;
      values.previousState = null;
      if (restored === "discovered") {
        const config = serializeCandidateConfig(candidate);
        if (existing.config !== config) {
          values.config = config;
        }
      }
    }
    // enabled/disabled/ignored: discovery may only refresh `path`; name and config
    // remain user-managed and the proposed config is intentionally not parsed.

    if (Object.keys(values).length > 0) {
      values.updatedAt = now;
      tx.update(services).set(values).where(eq(services.id, existing.id)).run();
    }

    return {
      service: hydrateService(requireServiceRowIn(tx, existing.id)) as ServiceOfType<C["type"]>,
      created: false,
    };
  });
}

export function markMissingServices(
  db: Database,
  serverId: string,
  coverage: Partial<Record<ServiceType, Set<string>>>,
  now: number,
): number {
  const entries = Object.entries(coverage).filter(
    (entry): entry is [ServiceType, Set<string>] =>
      isServiceType(entry[0]) && entry[1] instanceof Set,
  );

  if (entries.length === 0) return 0;

  return db.transaction((tx) => {
    let marked = 0;

    for (const [type, seen] of entries) {
      const rows = tx
        .select()
        .from(services)
        .where(
          and(
            eq(services.serverId, serverId),
            eq(services.type, type),
            inArray(services.state, ["discovered", "enabled", "disabled"]),
          ),
        )
        .all();

      for (const row of rows) {
        if (seen.has(row.identifier)) continue;

        tx.update(services)
          .set({ state: "missing", previousState: row.state, updatedAt: now })
          .where(eq(services.id, row.id))
          .run();
        marked += 1;
      }
    }

    return marked;
  });
}

export function updateServiceConfig(
  db: Database,
  id: string,
  config: ServiceCandidate["config"],
): Service {
  const row = requireServiceRow(db, id);
  const type = requireStoredType(row);
  const parsed = parseServiceConfig(type, config);

  db.update(services)
    .set({ config: JSON.stringify(parsed), updatedAt: nextUpdatedAt(row.updatedAt) })
    .where(eq(services.id, id))
    .run();

  return hydrateService(requireServiceRow(db, id));
}

export interface ServiceEditablePatch {
  name?: string;
  config?: unknown;
}

/**
 * Persists the user-editable service fields in one update. Every PATCH bumps
 * `updatedAt` monotonically so it is a usable preview snapshot version even
 * when two edits happen within the same millisecond.
 */
export function updateServiceDetails(
  db: Database,
  id: string,
  patch: ServiceEditablePatch,
): Service {
  const row = requireServiceRow(db, id);
  const type = requireStoredType(row);
  const values: ServiceValues = {};

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name.length === 0) {
      throw new UpdaterError("VALIDATION_ERROR", "Service name must not be empty");
    }
    values.name = name;
  }
  if (patch.config !== undefined) {
    values.config = JSON.stringify(parseServiceConfig(type, patch.config));
  }
  if (Object.keys(values).length === 0) {
    throw new UpdaterError("VALIDATION_ERROR", "Service patch must contain at least one field");
  }

  values.updatedAt = nextUpdatedAt(row.updatedAt);
  db.update(services).set(values).where(eq(services.id, id)).run();

  return hydrateService(requireServiceRow(db, id));
}

export function setServiceState(db: Database, id: string, state: ServiceState): Service {
  if (!isServiceState(state)) {
    throw new UpdaterError("VALIDATION_ERROR", `Invalid service state "${String(state)}"`);
  }

  const row = requireServiceRow(db, id);
  if (state === "missing" && row.state === "ignored") {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Ignored service ${id} cannot transition to missing`,
    );
  }

  const values: ServiceValues = { state, updatedAt: nextUpdatedAt(row.updatedAt) };

  if (state === "missing") {
    if (row.state !== "missing") {
      values.previousState = row.state;
    }
  } else {
    values.previousState = null;
  }

  db.update(services).set(values).where(eq(services.id, id)).run();

  return hydrateService(requireServiceRow(db, id));
}

export function updateServiceCheck(
  db: Database,
  serviceId: string,
  result: CheckResult,
  checkedAt: number,
): Service {
  assertValidCheckStatus(result);
  requireServiceRow(db, serviceId);

  // Serialize before opening the transaction: an invalid `details` value must
  // fail the call without touching either the service or its check history.
  const details = serializeCheckDetails(result);
  // Preserve the reason behind an `unknown` check without mislabeling the
  // service status as an error. Any error code/message is explanatory data.
  const lastError =
    result.status === "error" || result.errorCode !== undefined || result.errorMessage !== undefined
      ? (result.errorMessage ?? result.errorCode ?? null)
      : null;

  return db.transaction((tx) => {
    tx.update(services)
      .set({
        status: result.status,
        currentVersion: result.currentVersion,
        availableVersion: result.availableVersion,
        updateAvailable: result.updateAvailable,
        lastCheckedAt: checkedAt,
        lastError,
      })
      .where(eq(services.id, serviceId))
      .run();

    tx.insert(serviceChecks)
      .values({
        id: nanoid(),
        serviceId,
        checkedAt,
        status: result.status,
        currentVersion: result.currentVersion,
        availableVersion: result.availableVersion,
        details,
      })
      .run();

    // Hydrate inside the transaction: if stored config became corrupt, both
    // writes roll back instead of committing data that cannot be read back.
    return hydrateService(requireServiceRowIn(tx, serviceId));
  });
}

/** Records a successful apply without changing the config version. */
export function markServiceApplied(db: Database, id: string, appliedAt: number): Service {
  requireServiceRow(db, id);

  db.update(services).set({ lastAppliedAt: appliedAt }).where(eq(services.id, id)).run();

  return hydrateService(requireServiceRow(db, id));
}

export function deleteServiceIfNotEnabled(db: Database, id: string): boolean {
  const row = getServiceRow(db, id);
  if (row === undefined) return false;

  if (row.state === "enabled") {
    throw new UpdaterError(
      "SERVICE_ENABLED",
      `Service ${id} is enabled and cannot be deleted; disable it first`,
    );
  }

  deleteBatchItemsForService(db, id);

  return db.delete(services).where(eq(services.id, id)).run().changes > 0;
}

function nextUpdatedAt(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

function requireServiceRow(db: Database, id: string): ServiceRow {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service ${id} not found`);
  }

  return row;
}

function requireServiceRowIn(db: Pick<Database, "select">, id: string): ServiceRow {
  const row = db.select().from(services).where(eq(services.id, id)).get();
  if (row === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service ${id} not found`);
  }

  return row;
}

function requireStoredType(row: ServiceRow): ServiceType {
  if (!isServiceType(row.type)) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `CONFIG_INVALID: unknown stored service type "${row.type}" for ${row.id}`,
    );
  }

  return row.type;
}

function validateCandidateIdentity(candidate: ServiceCandidate): void {
  if (candidate.name.trim().length === 0) {
    throw new UpdaterError("VALIDATION_ERROR", "Service name must not be empty");
  }
  if (candidate.identifier.trim().length === 0) {
    throw new UpdaterError("VALIDATION_ERROR", "Service identifier must not be empty");
  }
  if (candidate.path !== null) {
    try {
      assertSafeAbsolutePath(candidate.path, `${candidate.type}.path`);
    } catch (cause) {
      if (cause instanceof UpdaterError) {
        throw new UpdaterError("CONFIG_INVALID", `CONFIG_INVALID: ${cause.message}`, { cause });
      }
      throw cause;
    }
  }
}

function serializeCandidateConfig(candidate: ServiceCandidate): string {
  return JSON.stringify(parseServiceConfig(candidate.type, candidate.config));
}

function restoreState(previousState: string | null): ServiceState {
  if (
    previousState === "discovered" ||
    previousState === "enabled" ||
    previousState === "disabled" ||
    previousState === "ignored"
  ) {
    return previousState;
  }

  return "discovered";
}

function toArray<T>(value: T | readonly T[] | undefined): T[] | undefined {
  if (value === undefined) return undefined;

  return Array.isArray(value) ? [...value] : [value as T];
}

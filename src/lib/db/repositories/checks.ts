import { desc, eq, lt } from "drizzle-orm";

import { UpdaterError } from "@/lib/errors";
import type { CheckResult } from "@/lib/domain/types";
import { isServiceStatus, type ServiceStatus } from "@/lib/domain/types";

import type { Database } from "../client";
import { serviceChecks, type ServiceCheckRow } from "../schema";

export type { ServiceCheckRow } from "../schema";

export interface ServiceCheck {
  id: string;
  serviceId: string;
  checkedAt: number;
  status: ServiceStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  details: Record<string, unknown>;
}

/**
 * Error metadata is not stored in dedicated columns; it lives in `details`
 * alongside strategy-specific information.
 */
export function checkResultDetails(result: CheckResult): Record<string, unknown> {
  return {
    ...result.details,
    ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    ...(result.errorMessage === undefined ? {} : { errorMessage: result.errorMessage }),
  };
}

function parseDetails(row: ServiceCheckRow): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.details);
  } catch (cause) {
    throw new UpdaterError("INTERNAL", `Service check "${row.id}" has invalid details JSON`, {
      cause,
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new UpdaterError("INTERNAL", `Service check "${row.id}" details must be an object`);
  }

  return parsed as Record<string, unknown>;
}

export function hydrateServiceCheck(row: ServiceCheckRow): ServiceCheck {
  if (!isServiceStatus(row.status)) {
    throw new UpdaterError(
      "INTERNAL",
      `Service check "${row.id}" has unknown status "${row.status}"`,
    );
  }

  return {
    id: row.id,
    serviceId: row.serviceId,
    checkedAt: row.checkedAt,
    status: row.status,
    currentVersion: row.currentVersion,
    availableVersion: row.availableVersion,
    details: parseDetails(row),
  };
}

export function insertServiceCheck(
  db: Database,
  serviceId: string,
  result: CheckResult,
  checkedAt: number,
): ServiceCheck {
  const row = db
    .insert(serviceChecks)
    .values({
      serviceId,
      checkedAt,
      status: result.status,
      currentVersion: result.currentVersion,
      availableVersion: result.availableVersion,
      details: JSON.stringify(checkResultDetails(result)),
    })
    .returning()
    .get();

  if (row === undefined) {
    throw new UpdaterError("INTERNAL", "Failed to insert service check");
  }

  return hydrateServiceCheck(row);
}

/** Returns checks for a service, newest first. */
export function listServiceChecks(db: Database, serviceId: string, limit = 50): ServiceCheck[] {
  return db
    .select()
    .from(serviceChecks)
    .where(eq(serviceChecks.serviceId, serviceId))
    .orderBy(desc(serviceChecks.checkedAt), desc(serviceChecks.id))
    .limit(limit)
    .all()
    .map(hydrateServiceCheck);
}

export function deleteServiceChecksBefore(db: Database, before: number): number {
  return db.delete(serviceChecks).where(lt(serviceChecks.checkedAt, before)).run().changes;
}

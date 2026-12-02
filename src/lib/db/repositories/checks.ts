import { desc, eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "@/lib/db/client";
import { serviceChecks, type ServiceCheckRow } from "@/lib/db/schema";
import { isServiceStatus, type CheckResult } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import { DEFAULT_BATCH_DELETE_OPTIONS, type BatchDeleteOptions } from "@/lib/jobs/types";

const DEFAULT_CHECK_LIMIT = 100;

export function assertValidCheckStatus(result: CheckResult): void {
  if (!isServiceStatus(result.status)) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Invalid service check status "${String(result.status)}"`,
    );
  }
}

export function serializeCheckDetails(result: CheckResult): string {
  return JSON.stringify(result.details ?? {});
}

export function insertServiceCheck(
  db: Database,
  serviceId: string,
  result: CheckResult,
  checkedAt: number,
): ServiceCheckRow {
  assertValidCheckStatus(result);

  const id = nanoid();

  db.insert(serviceChecks)
    .values({
      id,
      serviceId,
      checkedAt,
      status: result.status,
      currentVersion: result.currentVersion,
      availableVersion: result.availableVersion,
      details: serializeCheckDetails(result),
    })
    .run();

  const row = db.select().from(serviceChecks).where(eq(serviceChecks.id, id)).get();
  if (row === undefined) {
    throw new Error(`Inserted service check ${id} could not be read back`);
  }

  return row;
}

export function listServiceChecks(
  db: Database,
  serviceId: string,
  limit = DEFAULT_CHECK_LIMIT,
): ServiceCheckRow[] {
  if (!Number.isInteger(limit) || limit <= 0) {
    return [];
  }

  return db
    .select()
    .from(serviceChecks)
    .where(eq(serviceChecks.serviceId, serviceId))
    .orderBy(desc(serviceChecks.checkedAt), desc(serviceChecks.id))
    .limit(limit)
    .all();
}

/**
 * Deletes old service checks in bounded batches. Each batch is its own short
 * transaction, so a large history never blocks the process in one long DELETE.
 */
export function deleteServiceChecksBefore(
  db: Database,
  before: number,
  options: BatchDeleteOptions = {},
): number {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_DELETE_OPTIONS.batchSize;
  const maxBatches = options.maxBatches ?? DEFAULT_BATCH_DELETE_OPTIONS.maxBatches;

  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw validationError("batchSize must be a positive integer");
  }
  if (!Number.isInteger(maxBatches) || maxBatches < 0) {
    throw validationError("maxBatches must be a non-negative integer");
  }

  let deleted = 0;

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const changes = db.transaction(
      (tx) =>
        tx.run(sql`
          delete from ${serviceChecks}
          where rowid in (
            select rowid
            from ${serviceChecks}
            where checkedAt < ${before}
            order by checkedAt asc, id asc
            limit ${batchSize}
          )
        `).changes,
      { behavior: "immediate" },
    );

    deleted += changes;
    if (changes < batchSize) {
      break;
    }
  }

  return deleted;
}

function validationError(message: string): UpdaterError {
  return new UpdaterError("VALIDATION_ERROR", message);
}

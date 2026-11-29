import { asc, eq } from "drizzle-orm";

import type { Database } from "../client";
import { packageUpdates, servers, type PackageUpdateRow, type ServerRow } from "../schema";

export type { PackageUpdateRow } from "../schema";

export interface PackageUpdateInput {
  package: string;
  currentVersion: string;
  newVersion: string;
  isSecurity?: boolean;
}

export interface PackageCheckTimes {
  packagesCheckedAt?: number | null;
  lastAptCheckAt?: number | null;
}

/**
 * Replaces the complete apt update list for a server. Runs in a transaction so
 * a failed insert never leaves the server with a partially updated list.
 */
export function replacePackageUpdates(
  db: Database,
  serverId: string,
  rows: readonly PackageUpdateInput[],
  checkedAt: number,
): PackageUpdateRow[] {
  return db.transaction((tx) => {
    tx.delete(packageUpdates).where(eq(packageUpdates.serverId, serverId)).run();

    if (rows.length === 0) {
      return [];
    }

    return tx
      .insert(packageUpdates)
      .values(
        rows.map((row) => ({
          serverId,
          package: row.package,
          currentVersion: row.currentVersion,
          newVersion: row.newVersion,
          isSecurity: row.isSecurity ?? false,
          checkedAt,
        })),
      )
      .returning()
      .all();
  });
}

export function listPackageUpdates(db: Database, serverId: string): PackageUpdateRow[] {
  return db
    .select()
    .from(packageUpdates)
    .where(eq(packageUpdates.serverId, serverId))
    .orderBy(asc(packageUpdates.package))
    .all();
}

/**
 * Updates the package check timestamp and/or the apt check timestamp on the
 * owning server. Omitted fields are left unchanged.
 */
export function updatePackageCheckTimes(
  db: Database,
  serverId: string,
  times: PackageCheckTimes,
): ServerRow | undefined {
  const values: Partial<typeof servers.$inferInsert> = { updatedAt: Date.now() };

  if (times.packagesCheckedAt !== undefined) {
    values.packagesCheckedAt = times.packagesCheckedAt;
  }
  if (times.lastAptCheckAt !== undefined) {
    values.lastAptCheckAt = times.lastAptCheckAt;
  }

  return db.update(servers).set(values).where(eq(servers.id, serverId)).returning().get();
}

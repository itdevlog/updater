import { asc, eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { packageUpdates, type PackageUpdateRow } from "@/lib/db/schema";
import {
  updateServer,
  type ServerRow,
  type UpdateServerInput,
} from "@/lib/db/repositories/servers";
import type { PackageUpdateInput } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";

export type { PackageUpdateInput, PackageUpdateRow };

export interface PackageCheckTimes {
  packagesCheckedAt?: number | null;
  lastAptCheckAt?: number | null;
}

/**
 * Atomically replaces a server's APT snapshot. Callers must only use this after
 * a complete, successful apt check; an empty `rows` array intentionally clears
 * the previous snapshot.
 */
export function replacePackageUpdates(
  db: Database,
  serverId: string,
  rows: readonly PackageUpdateInput[],
  checkedAt: number,
): PackageUpdateRow[] {
  const unique = new Map<string, PackageUpdateInput>();

  for (const row of rows) {
    const packageName = row.package.trim();
    if (packageName.length === 0) {
      throw new UpdaterError("VALIDATION_ERROR", "Package name must not be empty");
    }
    if (row.currentVersion.length === 0 || row.newVersion.length === 0) {
      throw new UpdaterError(
        "VALIDATION_ERROR",
        `Package ${packageName} must have current and new versions`,
      );
    }

    unique.set(packageName, {
      package: packageName,
      currentVersion: row.currentVersion,
      newVersion: row.newVersion,
      isSecurity: row.isSecurity ?? false,
    });
  }

  return db.transaction((tx) => {
    tx.delete(packageUpdates).where(eq(packageUpdates.serverId, serverId)).run();

    if (unique.size > 0) {
      tx.insert(packageUpdates)
        .values(
          [...unique.values()].map((row) => ({
            serverId,
            package: row.package,
            currentVersion: row.currentVersion,
            newVersion: row.newVersion,
            isSecurity: row.isSecurity,
            checkedAt,
          })),
        )
        .run();
    }

    return tx
      .select()
      .from(packageUpdates)
      .where(eq(packageUpdates.serverId, serverId))
      .orderBy(asc(packageUpdates.package))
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

export function updatePackageCheckTimes(
  db: Database,
  serverId: string,
  times: PackageCheckTimes,
): ServerRow {
  const patch: UpdateServerInput = {};

  if (times.packagesCheckedAt !== undefined) {
    patch.packagesCheckedAt = times.packagesCheckedAt;
  }
  if (times.lastAptCheckAt !== undefined) {
    patch.lastAptCheckAt = times.lastAptCheckAt;
  }

  return updateServer(db, serverId, patch);
}

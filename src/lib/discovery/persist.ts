import type { Database } from "@/lib/db/client";
import {
  markMissingServices,
  upsertDiscoveredService,
  type ServiceKey,
} from "@/lib/db/repositories/services";
import { updateServerDiscovery, updateServerStatus } from "@/lib/db/repositories/servers";
import type { ServiceType } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";

import type { ScanResult } from "./types";

export interface PersistScanResult {
  created: number;
  updated: number;
  missing: number;
}

/**
 * Types whose discovery step completed successfully. `undefined` means the
 * result predates structured steps, so every type is eligible for `missing`.
 */
function scannedTypes(result: ScanResult): ServiceType[] | undefined {
  const steps = result.steps;
  if (steps === undefined) {
    return undefined;
  }

  const types: ServiceType[] = [];
  if (steps.compose) types.push("compose");
  if (steps.git) types.push("git");
  if (steps.systemd) types.push("systemd");
  if (steps.containers) types.push("container");
  return types;
}

/**
 * Persists a finished scan: refreshes the server's environment and online
 * status, upserts every candidate (preserving user-owned state/config through
 * the repository), and marks previously seen services that disappeared.
 */
export function persistScanResult(
  db: Database,
  serverId: string,
  result: ScanResult,
  now: number,
): PersistScanResult {
  const server = updateServerDiscovery(db, serverId, {
    osName: result.environment.os?.name ?? null,
    osVersion: result.environment.os?.version ?? null,
    dockerVersion: result.environment.dockerVersion,
    composeVersion: result.environment.composeVersion,
    systemdAvailable: result.environment.systemdAvailable,
    aptAvailable: result.environment.aptAvailable,
  });
  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server "${serverId}" not found`);
  }

  updateServerStatus(db, serverId, {
    status: "online",
    lastSeenAt: now,
    lastError: null,
  });

  let created = 0;
  let updated = 0;
  const seen: ServiceKey[] = [];

  for (const candidate of result.candidates) {
    const outcome = upsertDiscoveredService(db, serverId, candidate, now);
    if (outcome.created) {
      created += 1;
    } else {
      updated += 1;
    }
    seen.push({ type: candidate.type, identifier: candidate.identifier });
  }

  const missing = markMissingServices(db, serverId, seen, now, scannedTypes(result));

  return { created, updated, missing };
}

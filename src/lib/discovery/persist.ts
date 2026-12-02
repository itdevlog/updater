import type { Database } from "@/lib/db/client";
import { markMissingServices, upsertDiscoveredService } from "@/lib/db/repositories/services";
import { updateServerDiscovery, updateServerStatus } from "@/lib/db/repositories/servers";
import type { ServiceCandidate, ServiceType } from "@/lib/domain/types";
import type { ScanResult } from "@/lib/discovery/types";

const SERVICE_TYPES: readonly ServiceType[] = ["compose", "git", "systemd", "container"];

export interface PersistScanCounts {
  created: number;
  updated: number;
  missing: number;
}

/**
 * Applies one scan result. Only types whose coverage is `complete` feed
 * mark-missing; partial or failed coverage never turns a stored service into
 * `missing`.
 */
export function persistScanResult(
  db: Database,
  serverId: string,
  result: ScanResult,
  now: number,
): PersistScanCounts {
  if (result.environment !== undefined) {
    updateServerDiscovery(db, serverId, {
      osName: result.environment.osName,
      osVersion: result.environment.osVersion,
      dockerVersion: result.environment.dockerVersion,
      composeVersion: result.environment.composeVersion,
      systemdAvailable: result.environment.systemdAvailable,
      aptAvailable: result.environment.aptAvailable,
    });
  }

  updateServerStatus(db, serverId, {
    status: "online",
    lastSeenAt: now,
    lastError: null,
  });

  const seen: Partial<Record<ServiceType, Set<string>>> = {};
  for (const type of SERVICE_TYPES) {
    if (result.coverage[type]?.status === "complete") {
      seen[type] = new Set<string>();
    }
  }

  let created = 0;
  let updated = 0;
  const persisted = new Set<string>();

  for (const candidate of result.candidates) {
    const key = `${candidate.type}\u0000${candidate.identifier}`;
    if (persisted.has(key)) {
      continue;
    }
    persisted.add(key);

    const outcome = upsertDiscoveredService(db, serverId, candidate, now);
    if (outcome.created) {
      created += 1;
    } else {
      updated += 1;
    }

    seen[candidate.type]?.add(candidate.identifier);
  }

  const missing = markMissingServices(db, serverId, seen, now);

  return { created, updated, missing };
}

/** Keeps the scan job result shape JSON-safe for coverage/warnings persistence. */
export function scanResultJobResult(result: ScanResult): {
  warnings: string[];
  coverage: ScanResult["coverage"];
  candidates: ServiceCandidate[];
} {
  return {
    warnings: [...result.warnings],
    coverage: result.coverage,
    candidates: result.candidates,
  };
}

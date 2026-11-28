import type { ErrorCode } from "@/lib/errors";

import type { ServiceConfigFor } from "./service-config";

export const SERVICE_TYPES = ["compose", "git", "systemd", "container"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

export const SERVICE_STATES = ["discovered", "enabled", "disabled", "ignored", "missing"] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

export const SERVICE_STATUSES = ["ok", "update_available", "unknown", "error"] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

export function isServiceType(value: string): value is ServiceType {
  return (SERVICE_TYPES as readonly string[]).includes(value);
}

export function isServiceState(value: string): value is ServiceState {
  return (SERVICE_STATES as readonly string[]).includes(value);
}

export function isServiceStatus(value: string): value is ServiceStatus {
  return (SERVICE_STATUSES as readonly string[]).includes(value);
}

/**
 * Candidate produced by discovery/scan and consumed by
 * `upsertDiscoveredService`. `config` is already typed for `type`.
 */
export type ServiceCandidate = {
  [T in ServiceType]: {
    type: T;
    name: string;
    identifier: string;
    path: string | null;
    config: ServiceConfigFor<T>;
  };
}[ServiceType];

/** Result of checking one service for an available update. */
export interface CheckResult {
  status: ServiceStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  updateAvailable: boolean;
  details: Record<string, unknown>;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

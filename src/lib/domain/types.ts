import type { ErrorCode } from "@/lib/errors";
import type { ServiceConfigMap } from "@/lib/domain/service-config";

export const SERVICE_TYPES = ["compose", "git", "systemd", "container"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

export const SERVICE_STATES = ["discovered", "enabled", "disabled", "ignored", "missing"] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

export const SERVICE_STATUSES = ["ok", "update_available", "unknown", "error"] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

interface ServiceCandidateBase {
  name: string;
  identifier: string;
  path: string | null;
}

/** Discovery result accepted by scan persistence and service upsert. */
export type ServiceCandidate =
  | (ServiceCandidateBase & { type: "compose"; config: ServiceConfigMap["compose"] })
  | (ServiceCandidateBase & { type: "git"; config: ServiceConfigMap["git"] })
  | (ServiceCandidateBase & { type: "systemd"; config: ServiceConfigMap["systemd"] })
  | (ServiceCandidateBase & { type: "container"; config: ServiceConfigMap["container"] });

/** Result of a single service check, before it is persisted. */
export interface CheckResult {
  status: ServiceStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  updateAvailable: boolean;
  details: Record<string, unknown>;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

/** Normalized APT row accepted by the package snapshot repository. */
export interface PackageUpdateInput {
  package: string;
  currentVersion: string;
  newVersion: string;
  isSecurity: boolean;
}

export function isServiceType(value: string): value is ServiceType {
  return (SERVICE_TYPES as readonly string[]).includes(value);
}

export function isServiceState(value: string): value is ServiceState {
  return (SERVICE_STATES as readonly string[]).includes(value);
}

export function isServiceStatus(value: string): value is ServiceStatus {
  return (SERVICE_STATUSES as readonly string[]).includes(value);
}

import type { InferSelectModel } from "drizzle-orm";
import type { services } from "@/lib/db/schema";
import {
  parseServiceConfig,
  type ComposeConfig,
  type ContainerConfig,
  type GitConfig,
  type ServiceConfigMap,
  type SystemdConfig,
} from "@/lib/domain/service-config";
import {
  isServiceState,
  isServiceStatus,
  isServiceType,
  type ServiceCandidate,
  type ServiceState,
  type ServiceStatus,
  type ServiceType,
} from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";

export type { ServiceCandidate };

export type ServiceRow = InferSelectModel<typeof services>;

type ServiceBase = Omit<ServiceRow, "type" | "config" | "state" | "status"> & {
  state: ServiceState;
  status: ServiceStatus;
};

export type Service =
  | (ServiceBase & { type: "compose"; config: ComposeConfig })
  | (ServiceBase & { type: "git"; config: GitConfig })
  | (ServiceBase & { type: "systemd"; config: SystemdConfig })
  | (ServiceBase & { type: "container"; config: ContainerConfig });

export type ServiceOfType<T extends ServiceType> = Extract<Service, { type: T }>;

export function hydrateService(row: ServiceRow): Service {
  if (!isServiceType(row.type)) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `CONFIG_INVALID: unknown stored service type "${row.type}" for ${row.id}`,
    );
  }
  if (!isServiceState(row.state)) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Invalid stored service state "${row.state}" for ${row.id}`,
    );
  }
  if (!isServiceStatus(row.status)) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Invalid stored service status "${row.status}" for ${row.id}`,
    );
  }

  const base: ServiceBase = { ...row, state: row.state, status: row.status };

  switch (row.type) {
    case "compose":
      return { ...base, type: "compose", config: parseStoredConfig("compose", row) };
    case "git":
      return { ...base, type: "git", config: parseStoredConfig("git", row) };
    case "systemd":
      return { ...base, type: "systemd", config: parseStoredConfig("systemd", row) };
    case "container":
      return { ...base, type: "container", config: parseStoredConfig("container", row) };
  }
}

function parseStoredConfig<T extends ServiceType>(
  type: T,
  row: Pick<ServiceRow, "id" | "config">,
): ServiceConfigMap[T] {
  let value: unknown;
  try {
    value = JSON.parse(row.config);
  } catch (cause) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `CONFIG_INVALID: invalid stored ${type} config JSON for ${row.id}`,
      { cause },
    );
  }

  return parseServiceConfig(type, value);
}

import type { ServiceRow } from "@/lib/db/schema";
import { UpdaterError } from "@/lib/errors";

import { parseServiceConfig, type ServiceConfigFor } from "./service-config";
import { isServiceState, isServiceStatus, isServiceType } from "./types";
import type { ServiceState, ServiceStatus, ServiceType } from "./types";

export type { ServiceRow } from "@/lib/db/schema";

type ServiceBaseRow = Omit<ServiceRow, "type" | "config" | "state" | "status">;

/**
 * A service with its `config` JSON parsed into the shape matching `type`.
 */
export type Service = {
  [T in ServiceType]: ServiceBaseRow & {
    type: T;
    config: ServiceConfigFor<T>;
    state: ServiceState;
    status: ServiceStatus;
  };
}[ServiceType];

/**
 * Converts a raw DB row into a domain service. Stored config JSON is validated
 * on every read so corrupted data fails loudly instead of reaching a strategy.
 */
export function hydrateService(row: ServiceRow): Service {
  if (!isServiceType(row.type)) {
    throw new UpdaterError("INTERNAL", `Service "${row.id}" has unknown type "${row.type}"`);
  }

  let rawConfig: unknown;
  try {
    rawConfig = JSON.parse(row.config);
  } catch (cause) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      `CONFIG_INVALID: service "${row.id}" has invalid config JSON`,
      { cause },
    );
  }

  if (!isServiceState(row.state)) {
    throw new UpdaterError("INTERNAL", `Service "${row.id}" has unknown state "${row.state}"`);
  }
  if (!isServiceStatus(row.status)) {
    throw new UpdaterError("INTERNAL", `Service "${row.id}" has unknown status "${row.status}"`);
  }

  const config = parseServiceConfig(row.type, rawConfig);

  return {
    ...row,
    type: row.type,
    config,
    state: row.state,
    status: row.status,
  } as Service;
}

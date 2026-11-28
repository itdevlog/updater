import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";

import { applyCompose, assertComposeService, checkCompose, previewCompose } from "./compose";
import type { UpdateStrategy } from "./types";

export * from "./compose";
export * from "./docker";
export * from "./types";

export const composeStrategy: UpdateStrategy = {
  type: "compose",
  check: (ctx, service) => checkCompose(ctx, assertComposeService(service)),
  apply: (ctx, service, log) => applyCompose(ctx, assertComposeService(service), log),
  preview: (service) => previewCompose(assertComposeService(service)),
};

/**
 * Returns the strategy for a service type. Only Compose is implemented in this
 * task; the remaining strategies arrive in Task 11.
 */
export function strategyFor(service: Service): UpdateStrategy {
  switch (service.type) {
    case "compose":
      return composeStrategy;
    case "git":
    case "systemd":
    case "container":
      throw new UpdaterError(
        "NOT_IMPLEMENTED",
        `update strategy for "${service.type}" is not implemented yet`,
      );
  }

  throw new UpdaterError("INTERNAL", "unknown service type");
}

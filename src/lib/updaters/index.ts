import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";

import { applyCompose, assertComposeService, checkCompose, previewCompose } from "./compose";
import {
  applyContainer,
  assertContainerService,
  checkContainer,
  previewContainer,
} from "./container";
import { applyGit, assertGitService, checkGit, gitCheckResult, previewGit } from "./git";
import { applySystemd, assertSystemdService, checkSystemd, previewSystemd } from "./systemd";
import type { UpdateStrategy } from "./types";

export * from "./compose";
export * from "./container";
export * from "./docker";
export * from "./git";
export * from "./systemd";
export * from "./types";

export const composeStrategy: UpdateStrategy = {
  type: "compose",
  check: (ctx, service) => checkCompose(ctx, assertComposeService(service)),
  apply: (ctx, service, log) => applyCompose(ctx, assertComposeService(service), log),
  preview: (service) => previewCompose(assertComposeService(service)),
};

export const gitStrategy: UpdateStrategy = {
  type: "git",
  check: async (ctx, service) =>
    gitCheckResult(await checkGit(ctx, assertGitService(service).config)),
  apply: (ctx, service, log) => applyGit(ctx, assertGitService(service), log),
  preview: (service) => previewGit(assertGitService(service)),
};

export const systemdStrategy: UpdateStrategy = {
  type: "systemd",
  check: (ctx, service) => checkSystemd(ctx, assertSystemdService(service)),
  apply: (ctx, service, log) => applySystemd(ctx, assertSystemdService(service), log),
  preview: (service) => previewSystemd(assertSystemdService(service)),
};

export const containerStrategy: UpdateStrategy = {
  type: "container",
  check: (ctx, service) => checkContainer(ctx, assertContainerService(service)),
  apply: (ctx, service, log) => applyContainer(ctx, assertContainerService(service), log),
  preview: (service) => previewContainer(assertContainerService(service)),
};

/** Returns the update strategy for any service type. */
export function strategyFor(service: Service): UpdateStrategy {
  switch (service.type) {
    case "compose":
      return composeStrategy;
    case "git":
      return gitStrategy;
    case "systemd":
      return systemdStrategy;
    case "container":
      return containerStrategy;
  }

  throw new UpdaterError("INTERNAL", "unknown service type");
}

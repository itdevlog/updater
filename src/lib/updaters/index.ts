import {
  hashCommandPlan,
  previewFromPlan,
  type CommandPlan,
  type CommandPreview,
} from "@/lib/domain/command-plan";
import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import { applyCompose, checkCompose, previewCompose } from "./compose";
import { applyContainer, checkContainer, previewContainer } from "./container";
import { applyGit, checkGit, previewGit } from "./git";
import { applySystemd, checkSystemd, previewSystemd } from "./systemd";
import type { UpdateStrategy } from "./types";

export * from "./types";
export * from "./docker";
export * from "./compose";
export * from "./git";
export * from "./systemd";
export * from "./container";

const composeStrategy: UpdateStrategy = {
  type: "compose",
  check: (ctx, service) => checkCompose(ctx, requireCompose(service)),
  buildPlan: (service) => previewCompose(requireCompose(service)),
  preview: (service) => previewFromPlan(previewCompose(requireCompose(service))),
  apply: (ctx, service, log, plan) => applyCompose(ctx, requireCompose(service), log, plan),
};

const gitStrategy: UpdateStrategy = {
  type: "git",
  check: (ctx, service) => checkGit(ctx, requireGit(service).config),
  buildPlan: (service) => previewGit(requireGit(service)),
  preview: (service) => previewFromPlan(previewGit(requireGit(service))),
  apply: (ctx, service, log, plan) => applyGit(ctx, requireGit(service), log, plan),
};

const systemdStrategy: UpdateStrategy = {
  type: "systemd",
  check: (ctx, service) => checkSystemd(ctx, requireSystemd(service)),
  buildPlan: (service) => previewSystemd(requireSystemd(service)),
  preview: (service) => previewFromPlan(previewSystemd(requireSystemd(service))),
  apply: (ctx, service, log, plan) => applySystemd(ctx, requireSystemd(service), log, plan),
};

const containerStrategy: UpdateStrategy = {
  type: "container",
  check: (ctx, service) => checkContainer(ctx, requireContainer(service)),
  buildPlan: (service) => previewContainer(requireContainer(service)),
  preview: (service) => previewFromPlan(previewContainer(requireContainer(service))),
  apply: (ctx, service, log, plan) => applyContainer(ctx, requireContainer(service), log, plan),
};

/** Selects the update strategy for an enabled service. */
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
}

export interface ServicePlanPreview {
  preview: CommandPreview[];
  commandPlan: CommandPlan;
  commandPlanHash: string;
  serviceUpdatedAt: number;
  warnings: string[];
}

/**
 * Builds the one immutable plan used by both preview and apply. The hash is the
 * Task 1 canonical SHA-256 so the apply route can reject a stale snapshot.
 */
export function buildServicePlanPreview(service: Service): ServicePlanPreview {
  const commandPlan = buildServiceCommandPlan(service);

  return {
    preview: previewFromPlan(commandPlan),
    commandPlan,
    commandPlanHash: hashCommandPlan(commandPlan),
    serviceUpdatedAt: service.updatedAt,
    warnings: planWarnings(service, commandPlan),
  };
}

/**
 * Read-only plan construction shared by preview and the apply route. A stored
 * Git config without a restart target is schema-valid but not applicable; it
 * previews as an empty plan and is rejected by apply instead of failing with a
 * generic configuration error.
 */
export function buildServiceCommandPlan(service: Service): CommandPlan {
  if (service.type === "git" && !hasText(service.config.restartCommand)) {
    return { version: 1, steps: [] };
  }

  return strategyFor(service).buildPlan(service);
}

function planWarnings(service: Service, plan: CommandPlan): string[] {
  const warnings: string[] = [];

  if (service.type === "git" && !hasText(service.config.restartCommand)) {
    warnings.push("A restart target is required; configure restartCommand before applying");
  }
  if (service.type === "container") {
    warnings.push("Container updates are read-only; apply is not supported");
  }
  if (service.type === "systemd") {
    if (service.config.repoPath !== null) {
      warnings.push("This systemd unit is updated through its linked git repository");
    } else if (
      service.config.updateCommand === null ||
      service.config.updateCommand.trim() === ""
    ) {
      warnings.push("No update command is configured; apply is not supported");
    }
  }
  if (plan.steps.length === 0) {
    warnings.push("The command plan is empty; there is nothing to apply");
  }

  return warnings;
}

function hasText(value: string | null): boolean {
  return value !== null && value.trim().length > 0;
}

function requireCompose(service: Service) {
  if (service.type !== "compose") {
    throw new UpdaterError("CONFIG_INVALID", `Expected a compose service, got "${service.type}"`);
  }

  return service;
}

function requireGit(service: Service) {
  if (service.type !== "git") {
    throw new UpdaterError("CONFIG_INVALID", `Expected a git service, got "${service.type}"`);
  }

  return service;
}

function requireSystemd(service: Service) {
  if (service.type !== "systemd") {
    throw new UpdaterError("CONFIG_INVALID", `Expected a systemd service, got "${service.type}"`);
  }

  return service;
}

function requireContainer(service: Service) {
  if (service.type !== "container") {
    throw new UpdaterError("CONFIG_INVALID", `Expected a container service, got "${service.type}"`);
  }

  return service;
}

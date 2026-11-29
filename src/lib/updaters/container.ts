import type { Service } from "@/lib/domain/service";
import type { CheckResult } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import type { ExecContext, LogSink } from "@/lib/ssh/types";

import { inspectImages } from "./docker";
import type { ApplyResult, CommandPreview } from "./types";

export type ContainerService = Extract<Service, { type: "container" }>;

/** Narrows a generic service to the standalone-container variant. */
export function assertContainerService(service: Service): ContainerService {
  if (service.type !== "container") {
    throw new UpdaterError("CONFIG_INVALID", `expected a container service, got "${service.type}"`);
  }
  return service;
}

function requireValue(value: string, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "" || text.includes("\0")) {
    throw new UpdaterError("CONFIG_INVALID", `${field} must be a non-empty value`);
  }
  return text;
}

/**
 * Checks a standalone container by comparing the local image digest with the
 * registry digest for the server architecture. Registry, local-image and
 * platform failures stay `unknown`; they never become "no updates".
 */
export async function checkContainer(
  ctx: ExecContext,
  service: ContainerService,
): Promise<CheckResult> {
  const containerName = requireValue(service.config.containerName, "container name");
  const image = requireValue(service.config.image, "container image");

  const arch = ctx.arch.trim();
  const result =
    arch === "" ? await inspectImages(ctx, [image]) : await inspectImages(ctx, [image], arch);
  const check = result.images[0];

  const currentVersion = check?.localDigests[0] ?? null;
  const availableVersion = check?.remoteDigest ?? null;

  return {
    status: result.status,
    currentVersion,
    availableVersion,
    updateAvailable: check?.updateAvailable ?? false,
    details: {
      containerName,
      image,
      arch: result.arch,
      localDigests: check?.localDigests ?? [],
      remoteDigest: availableVersion,
      ...(check?.error === undefined ? {} : { error: check.error }),
    },
  };
}

/**
 * Standalone containers are monitoring-only in this version; there is no safe
 * automatic update path, so preview returns no commands.
 */
export function previewContainer(service: ContainerService): CommandPreview[] {
  assertContainerService(service);
  return [];
}

/**
 * Standalone container updates are intentionally unsupported: the spec requires
 * monitoring only until the container is moved to Compose or updated manually.
 */
export function applyContainer(
  ctx: ExecContext,
  service: ContainerService,
  log: LogSink,
): Promise<ApplyResult> {
  void ctx;
  void log;
  assertContainerService(service);
  return Promise.reject(
    new UpdaterError(
      "APPLY_NOT_SUPPORTED",
      "Standalone containers are monitoring-only; update them manually or move them to Compose",
    ),
  );
}

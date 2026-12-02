import type { CommandPlan } from "@/lib/domain/command-plan";
import type { ServiceOfType } from "@/lib/domain/service";
import type { CheckResult } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import type { ExecContext, LogSink } from "@/lib/ssh/types";
import { inspectImages } from "./docker";
import type { ApplyResult } from "./types";

/**
 * Standalone containers are read-only. Their check reuses the strict Docker
 * digest rule: only an explicit index digest is comparable with RepoDigests.
 */
export async function checkContainer(
  ctx: ExecContext,
  service: ServiceOfType<"container">,
): Promise<CheckResult> {
  const config = service.config;
  const result = await inspectImages(ctx, [config.image], ctx.arch);
  const image = result.images[0];

  if (image === undefined) {
    return {
      status: "unknown",
      currentVersion: null,
      availableVersion: null,
      updateAvailable: false,
      details: {
        containerName: config.containerName,
        image: config.image,
        arch: result.arch,
        status: "unknown",
        localDigest: null,
        localDigests: [],
        remoteDigest: null,
        remoteKind: null,
      },
      errorCode: "COMMAND_FAILED",
      errorMessage: "Container image check produced no result",
    };
  }

  return {
    status: image.status,
    currentVersion: image.localDigest,
    availableVersion: image.remoteKind === "index" ? image.remoteDigest : null,
    updateAvailable: image.status === "update_available",
    details: {
      containerName: config.containerName,
      image: image.image,
      arch: result.arch,
      status: image.status,
      localDigest: image.localDigest,
      localDigests: image.localDigests,
      remoteDigest: image.remoteDigest,
      remoteKind: image.remoteKind,
    },
    ...(image.errorCode === undefined ? {} : { errorCode: image.errorCode }),
    ...(image.errorMessage === undefined ? {} : { errorMessage: image.errorMessage }),
  };
}

/** Containers are monitoring-only, so their immutable plan has no commands. */
export function previewContainer(service: ServiceOfType<"container">): CommandPlan {
  void service;

  return { version: 1, steps: [] };
}

/** Standalone containers are read-only in the MVP. */
export async function applyContainer(
  ctx: ExecContext,
  service: ServiceOfType<"container">,
  log: LogSink,
  plan: CommandPlan,
): Promise<ApplyResult> {
  void ctx;
  void service;
  void log;
  void plan;

  throw new UpdaterError(
    "APPLY_NOT_SUPPORTED",
    "Standalone container updates are read-only and cannot be applied",
  );
}

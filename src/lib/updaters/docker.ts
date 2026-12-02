import { shellQuote } from "@/lib/domain/command";
import type { ServiceStatus } from "@/lib/domain/types";
import { parseDockerRepoDigests } from "@/lib/discovery/parsers/docker";
import type { ExecContext } from "@/lib/ssh/types";
import { fetchRegistryDigest } from "./registry";
import {
  updaterCommand,
  updaterExecOptions,
  type ImageCheck,
  type ImageCheckResult,
} from "./types";

const ARCH_ALIASES: Record<string, string> = {
  x86_64: "amd64",
  "x86-64": "amd64",
  aarch64: "arm64",
};

/**
 * Reads local RepoDigests for an image. Any failure yields an empty list so the
 * caller reports `unknown` instead of incorrectly treating the image as current.
 */
export async function getLocalDigests(ctx: ExecContext, image: string): Promise<string[]> {
  const command = updaterCommand(
    `docker image inspect --format '{{json .RepoDigests}}' ${shellQuote(image)}`,
  );

  try {
    const result = await ctx.executor.exec(command, updaterExecOptions(ctx));
    if (result.code !== 0 || result.truncated === true) {
      return [];
    }

    return parseDockerRepoDigests(result.stdout);
  } catch {
    return [];
  }
}

/**
 * Resolves the remote manifest through the registry HTTP API, which is the only
 * source that supplies a top-level digest header for multi-arch images. A
 * digest is returned only when the registry explicitly provides it.
 */
export async function getRemoteDigest(
  ctx: ExecContext,
  image: string,
  arch: string,
): Promise<{ digest: string; kind: "index" | "platform" } | null> {
  // The registry digest identifies the index/tag; local platform matching is
  // handled by Docker itself. An unknown architecture still cannot compare.
  const architecture = normalizeArchitecture(arch);
  if (architecture === null || architecture === "unknown") {
    return null;
  }

  return fetchRegistryDigest(image, { signal: ctx.signal });
}

/**
 * Compares project images against their remote manifests. Only an explicit
 * index digest is comparable with local RepoDigests. Platform-specific digests,
 * pinned digests, missing local images, unknown architectures and registry
 * failures all remain `unknown`.
 */
export async function inspectImages(
  ctx: ExecContext,
  images: string[],
  arch?: string,
): Promise<ImageCheckResult> {
  const requestedArch = arch === undefined ? null : normalizeArchitecture(arch);

  if (images.length === 0) {
    return { status: "ok", arch: requestedArch, images: [] };
  }

  const resolvedArch = requestedArch ?? (await detectArchitecture(ctx));
  const checks: ImageCheck[] = [];

  for (const image of images) {
    checks.push(await inspectImage(ctx, image, resolvedArch));
  }

  return {
    status: aggregateStatus(checks.map((check) => check.status)),
    arch: resolvedArch,
    images: checks,
  };
}

async function inspectImage(
  ctx: ExecContext,
  image: string,
  arch: string | null,
): Promise<ImageCheck> {
  if (isPinnedByDigest(image)) {
    return unknownImage(image, {
      errorMessage: "Image is pinned by digest and cannot be compared to a moving tag",
    });
  }

  if (arch === null) {
    return unknownImage(image, {
      errorMessage: "Server architecture could not be determined",
    });
  }

  const localDigests = await getLocalDigests(ctx, image);
  const localDigest = localDigests[0] ?? null;
  const remote = await getRemoteDigest(ctx, image, arch);

  if (remote === null) {
    return unknownImage(image, {
      localDigest,
      localDigests,
      errorMessage: "Remote manifest could not be resolved",
    });
  }

  const base = {
    localDigest,
    localDigests,
    remoteDigest: remote.digest,
    remoteKind: remote.kind,
  };

  if (remote.kind !== "index") {
    return {
      image,
      status: "unknown",
      ...base,
      errorMessage: "Remote manifest is platform-specific and has no explicit index digest",
    };
  }

  if (localDigests.length === 0) {
    return {
      image,
      status: "unknown",
      ...base,
      errorMessage: "Local image has no RepoDigests",
    };
  }

  return {
    image,
    status: localDigests.includes(remote.digest) ? "ok" : "update_available",
    ...base,
  };
}

async function detectArchitecture(ctx: ExecContext): Promise<string | null> {
  const command = updaterCommand("docker info --format '{{.Architecture}}'");

  try {
    const result = await ctx.executor.exec(command, updaterExecOptions(ctx));
    if (result.code !== 0 || result.truncated === true) {
      return null;
    }

    return normalizeArchitecture(result.stdout);
  } catch {
    return null;
  }
}

function normalizeArchitecture(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) {
    return null;
  }

  return ARCH_ALIASES[trimmed] ?? trimmed;
}

function isPinnedByDigest(image: string): boolean {
  return image.includes("@");
}

function unknownImage(
  image: string,
  details: Partial<Omit<ImageCheck, "image" | "status">> = {},
): ImageCheck {
  return {
    image,
    status: "unknown",
    localDigest: null,
    localDigests: [],
    remoteDigest: null,
    remoteKind: null,
    ...details,
  };
}

function aggregateStatus(statuses: ServiceStatus[]): ServiceStatus {
  if (statuses.includes("error")) {
    return "error";
  }
  if (statuses.includes("update_available")) {
    return "update_available";
  }
  if (statuses.includes("unknown")) {
    return "unknown";
  }

  return "ok";
}

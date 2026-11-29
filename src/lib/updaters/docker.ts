import { shellQuote } from "@/lib/domain/command";
import {
  parseDockerImageInspect,
  parseDockerManifest,
  parseDockerRepoDigests,
  type LocalImageInfo,
} from "@/lib/discovery/parsers/docker";
import { UpdaterError } from "@/lib/errors";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecContext,
  type ExecResult,
} from "@/lib/ssh/types";

export type ImageCheckStatus = "ok" | "update_available" | "unknown";

/** Result of comparing one image's local and remote digests. */
export interface ImageCheck {
  image: string;
  localDigests: string[];
  remoteDigest: string | null;
  updateAvailable: boolean;
  status: ImageCheckStatus;
  /** Present when the image could not be checked (registry, local image, ...). */
  error?: string;
}

/** Aggregate result for a list of images. */
export interface ImageCheckResult {
  status: ImageCheckStatus;
  /** Manifest architecture selected for the remote digests (normalized). */
  arch: string | null;
  images: ImageCheck[];
}

const ARCH_ALIASES: Record<string, string> = {
  x86_64: "amd64",
  amd64: "amd64",
  aarch64: "arm64",
  arm64: "arm64",
  armv7l: "arm",
  armv7: "arm",
  armhf: "arm",
  armv6l: "arm",
  armv6: "arm",
  i386: "386",
  i486: "386",
  i586: "386",
  i686: "386",
  x86: "386",
};

/**
 * Maps the value reported by `docker info .Architecture` (`x86_64`,
 * `aarch64`, ...) to the architecture names used by image manifests.
 */
export function normalizeArch(value: string): string {
  const arch = value.trim().toLowerCase();
  return ARCH_ALIASES[arch] ?? arch;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function failureDetail(result: ExecResult): string {
  const detail = firstLine(result.stderr) || firstLine(result.stdout);
  return detail === "" ? "" : `: ${detail}`;
}

/**
 * Runs one updater command with the check timeout, output cap and the caller's
 * abort signal. Commands are not mutated or wrapped; callers pass exact,
 * already-quoted command lines.
 */
export function runUpdaterCommand(
  ctx: ExecContext,
  command: string,
  maxBytes = DEFAULT_MAX_OUTPUT_BYTES,
): Promise<ExecResult> {
  return ctx.executor.exec(command, {
    timeoutMs: ctx.timeoutMs > 0 ? ctx.timeoutMs : DEFAULT_EXEC_TIMEOUT_MS,
    maxBytes,
    signal: ctx.signal,
  });
}

async function detectArchitecture(ctx: ExecContext): Promise<string | null> {
  const result = await runUpdaterCommand(ctx, "docker info --format '{{.Architecture}}'");
  if (result.code !== 0) {
    return null;
  }

  const value = result.stdout.trim();
  return value === "" ? null : normalizeArch(value);
}

/**
 * Returns the bare digests recorded in an image's local `RepoDigests`.
 * A missing local image is a command failure rather than an empty list so the
 * caller can distinguish "unknown" from "no update".
 */
export async function getLocalDigests(ctx: ExecContext, image: string): Promise<string[]> {
  const result = await runUpdaterCommand(
    ctx,
    `docker image inspect --format '{{json .RepoDigests}}' ${shellQuote(image)}`,
  );
  if (result.code !== 0) {
    throw new UpdaterError(
      "COMMAND_FAILED",
      `docker image inspect for "${image}" failed with exit code ${result.code}${failureDetail(result)}`,
    );
  }

  return parseDockerRepoDigests(result.stdout);
}

/**
 * Reads a local image's repository digests together with its content (config)
 * digest (`.Id`). The config digest is the fallback used for multi-arch pulls,
 * where `RepoDigests` records the index/manifest-list digest rather than the
 * per-platform manifest digest.
 */
export async function getLocalImageInfo(ctx: ExecContext, image: string): Promise<LocalImageInfo> {
  const result = await runUpdaterCommand(
    ctx,
    `docker image inspect --format '{{json .RepoDigests}} {{.Id}}' ${shellQuote(image)}`,
  );
  if (result.code !== 0) {
    throw new UpdaterError(
      "COMMAND_FAILED",
      `docker image inspect for "${image}" failed with exit code ${result.code}${failureDetail(result)}`,
    );
  }

  return parseDockerImageInspect(result.stdout);
}

/**
 * Reads the remote digest for `image` and `arch` via `docker manifest inspect`.
 * Returns `null` when the manifest has no entry for the architecture (unknown
 * platform), and raises `COMMAND_FAILED` when the registry cannot be queried.
 */
export async function getRemoteDigest(
  ctx: ExecContext,
  image: string,
  arch: string,
): Promise<string | null> {
  return (await getRemoteImageInfo(ctx, image, arch)).digest;
}

/** Remote digest + content (config) digest selected for one architecture. */
export interface RemoteImageInfo {
  digest: string | null;
  configDigest: string | null;
}

/**
 * Reads the selected platform's manifest and config digests from
 * `docker manifest inspect --verbose`. `digest` is `null` when the manifest has
 * no entry for the architecture.
 */
export async function getRemoteImageInfo(
  ctx: ExecContext,
  image: string,
  arch: string,
): Promise<RemoteImageInfo> {
  const normalizedArch = normalizeArch(arch);
  const result = await runUpdaterCommand(
    ctx,
    `docker manifest inspect --verbose ${shellQuote(image)}`,
  );
  if (result.code !== 0) {
    throw new UpdaterError(
      "COMMAND_FAILED",
      `docker manifest inspect for "${image}" failed with exit code ${result.code}${failureDetail(result)}`,
    );
  }

  const manifest = parseDockerManifest(result.stdout, normalizedArch);
  return {
    digest: manifest?.digest ?? null,
    configDigest: manifest?.configDigest ?? null,
  };
}

function unknownImage(image: string, localDigests: string[], error: string): ImageCheck {
  return {
    image,
    localDigests,
    remoteDigest: null,
    updateAvailable: false,
    status: "unknown",
    error,
  };
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Compares local and remote digests for every image. A registry failure, a
 * missing local image or an unknown platform yields `unknown`; it never
 * degrades to `ok` ("no updates"). When `arch` is omitted the server
 * architecture is read from `docker info`.
 */
export async function inspectImages(
  ctx: ExecContext,
  images: string[],
  arch?: string,
): Promise<ImageCheckResult> {
  const unique: string[] = [];
  for (const candidate of images) {
    const image = candidate.trim();
    if (image !== "" && !unique.includes(image)) {
      unique.push(image);
    }
  }

  if (unique.length === 0) {
    return {
      status: "ok",
      arch: arch === undefined ? null : normalizeArch(arch),
      images: [],
    };
  }

  let resolvedArch: string | null;
  if (arch !== undefined) {
    resolvedArch = normalizeArch(arch);
  } else {
    try {
      resolvedArch = await detectArchitecture(ctx);
    } catch (error) {
      if (ctx.signal.aborted) {
        throw error;
      }
      resolvedArch = null;
    }
  }

  if (resolvedArch === null || resolvedArch === "") {
    return {
      status: "unknown",
      arch: null,
      images: unique.map((image) => unknownImage(image, [], "server architecture is unknown")),
    };
  }

  const checked: ImageCheck[] = [];
  for (const image of unique) {
    let localDigests: string[] = [];
    try {
      const local = await getLocalImageInfo(ctx, image);
      localDigests = local.digests;
      if (localDigests.length === 0) {
        checked.push(unknownImage(image, localDigests, "local image has no repository digests"));
        continue;
      }

      const remote = await getRemoteImageInfo(ctx, image, resolvedArch);
      if (remote.digest === null) {
        checked.push(
          unknownImage(
            image,
            localDigests,
            `no remote manifest for architecture "${resolvedArch}"`,
          ),
        );
        continue;
      }

      // Up to date when either a local repo digest matches the platform digest
      // (single-arch pull) or the local config digest matches the platform
      // config digest (multi-arch pull, where RepoDigests is the index digest).
      const digestMatches = localDigests.includes(remote.digest);
      const configMatches =
        remote.configDigest !== null && remote.configDigest === local.configDigest;
      const updateAvailable = !(digestMatches || configMatches);
      checked.push({
        image,
        localDigests,
        remoteDigest: remote.digest,
        updateAvailable,
        status: updateAvailable ? "update_available" : "ok",
      });
    } catch (error) {
      if (ctx.signal.aborted) {
        throw error;
      }
      checked.push(unknownImage(image, localDigests, errorText(error)));
    }
  }

  const status: ImageCheckStatus = checked.some((image) => image.status === "update_available")
    ? "update_available"
    : checked.some((image) => image.status === "unknown")
      ? "unknown"
      : "ok";

  return { status, arch: resolvedArch, images: checked };
}

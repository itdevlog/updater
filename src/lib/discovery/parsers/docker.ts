import { UpdaterError } from "@/lib/errors";

import type { ContainerInfo, DockerManifestInfo } from "../types";
import { decodeJson, decodeJsonLines, isRecord, stringField } from "./json";

function parseLabels(value: unknown): Record<string, string> {
  const labels: Record<string, string> = {};

  if (isRecord(value)) {
    for (const [key, label] of Object.entries(value)) {
      if (typeof label === "string" && key !== "") {
        labels[key] = label;
      }
    }
    return labels;
  }

  if (typeof value !== "string" || value.trim() === "") {
    return labels;
  }

  for (const pair of value.split(",")) {
    const separator = pair.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = pair.slice(0, separator).trim();
    if (key !== "") {
      labels[key] = pair.slice(separator + 1).trim();
    }
  }

  return labels;
}

/**
 * Parses `docker ps -a --format '{{json .}}'` output: one JSON object per
 * line. Compose labels are lifted into dedicated fields for deduplication.
 */
export function parseDockerPs(lines: string | string[]): ContainerInfo[] {
  const rows = Array.isArray(lines) ? lines : lines.split(/\r?\n/);
  const containers: ContainerInfo[] = [];

  for (const row of rows) {
    if (row.trim() === "") {
      continue;
    }

    const decoded = decodeJson(row, "docker ps");
    if (!isRecord(decoded)) {
      throw new UpdaterError("INTERNAL", "unexpected docker ps output: expected an object");
    }

    const id =
      stringField(decoded, "ID") ?? stringField(decoded, "Id") ?? stringField(decoded, "id");
    const name = stringField(decoded, "Names") ?? stringField(decoded, "Name");
    if (id === null && name === null) {
      continue;
    }

    const labels = parseLabels(decoded.Labels ?? decoded.labels);

    containers.push({
      id: id ?? "",
      name: (name ?? "").replace(/^\//, ""),
      image: stringField(decoded, "Image") ?? "",
      state: stringField(decoded, "State") ?? "",
      status: stringField(decoded, "Status") ?? "",
      labels,
      composeProject: labels["com.docker.compose.project"] ?? null,
      composeService: labels["com.docker.compose.service"] ?? null,
    });
  }

  return containers;
}

function collectDigests(value: unknown, digests: Set<string>): void {
  if (typeof value === "string") {
    const at = value.lastIndexOf("@");
    const digest = (at >= 0 ? value.slice(at + 1) : value).trim();
    if (digest !== "") {
      digests.add(digest);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectDigests(item, digests);
    }
    return;
  }

  if (isRecord(value)) {
    if (value.RepoDigests !== undefined) {
      collectDigests(value.RepoDigests, digests);
      return;
    }
    if (value.repoDigests !== undefined) {
      collectDigests(value.repoDigests, digests);
      return;
    }
    const digest = stringField(value, "digest") ?? stringField(value, "Digest");
    if (digest !== null) {
      collectDigests(digest, digests);
    }
  }
}

/**
 * Parses local image digests from `docker image inspect --format ...`. Accepts
 * one document or one JSON document per line, arrays of repo digests, and
 * inspect objects containing `RepoDigests`. Returns bare digests.
 */
export function parseDockerRepoDigests(json: unknown): string[] {
  const documents = decodeJsonLines(json, "docker image inspect");
  const digests = new Set<string>();

  for (const document of documents) {
    collectDigests(document, digests);
  }

  return [...digests];
}

/** Local image digests plus the content (config) digest from `.Id`. */
export interface LocalImageInfo {
  digests: string[];
  configDigest: string | null;
}

/**
 * Parses the combined output of
 * `docker image inspect --format '{{json .RepoDigests}} {{.Id}}'`: the compact
 * JSON array of repository digests followed by the `sha256:<hex>` config digest.
 */
export function parseDockerImageInspect(json: unknown): LocalImageInfo {
  const text = typeof json === "string" ? json.trim() : "";
  if (text === "") {
    return { digests: [], configDigest: null };
  }

  const close = text.indexOf("]");
  const digestsJson = close >= 0 ? text.slice(0, close + 1) : text;
  const rest = close >= 0 ? text.slice(close + 1).trim() : "";
  const configMatch = /^(sha256:\S+)$/.exec(rest);

  return {
    digests: parseDockerRepoDigests(digestsJson),
    configDigest: configMatch?.[1] ?? null,
  };
}

function descriptorOf(entry: Record<string, unknown>): Record<string, unknown> | null {
  for (const key of ["Descriptor", "descriptor"]) {
    const descriptor = entry[key];
    if (isRecord(descriptor)) {
      return descriptor;
    }
  }
  return null;
}

function platformOf(
  entry: Record<string, unknown>,
  descriptor: Record<string, unknown> | null,
): Record<string, unknown> | null {
  for (const value of [descriptor?.platform, entry.platform]) {
    if (isRecord(value)) {
      return value;
    }
  }
  return null;
}

function digestOf(
  entry: Record<string, unknown>,
  descriptor: Record<string, unknown> | null,
): string | null {
  for (const key of ["digest", "Digest"]) {
    const descriptorDigest = descriptor?.[key];
    if (typeof descriptorDigest === "string" && descriptorDigest !== "") {
      return descriptorDigest;
    }

    const entryDigest = entry[key];
    if (typeof entryDigest === "string" && entryDigest !== "") {
      return entryDigest;
    }
  }
  return null;
}

/**
 * Reads the content (config) digest of the selected platform. A single
 * manifest stores it under `config.digest`; a `docker manifest inspect
 * --verbose` multi-arch entry nests it under `SchemaV2Manifest.config.digest`
 * or `OCIManifest.config.digest`.
 */
function configDigestOf(entry: Record<string, unknown>): string | null {
  const direct = entry.config;
  if (isRecord(direct)) {
    const digest = stringField(direct, "digest");
    if (digest !== null && digest !== "") {
      return digest;
    }
  }

  for (const key of ["SchemaV2Manifest", "OCIManifest"]) {
    const manifest = entry[key];
    if (!isRecord(manifest)) {
      continue;
    }
    const config = manifest.config;
    if (!isRecord(config)) {
      continue;
    }
    const digest = stringField(config, "digest");
    if (digest !== null && digest !== "") {
      return digest;
    }
  }

  return null;
}

function manifestInfo(
  entry: Record<string, unknown>,
  descriptor: Record<string, unknown> | null,
): DockerManifestInfo | null {
  const digest = digestOf(entry, descriptor);
  if (digest === null) {
    return null;
  }

  const platform = platformOf(entry, descriptor);
  return {
    digest,
    configDigest: configDigestOf(entry),
    architecture: platform === null ? null : stringField(platform, "architecture"),
    os: platform === null ? null : stringField(platform, "os"),
  };
}

/**
 * Selects the manifest for `arch` from `docker manifest inspect --verbose`.
 * A multi-arch response is an array; unknown platforms return `null`. A
 * single manifest (`Descriptor.digest`/`digest`) is used as-is.
 */
export function parseDockerManifest(json: unknown, arch: string): DockerManifestInfo | null {
  const decoded = decodeJson(json, "docker manifest inspect");
  if (decoded === null) {
    return null;
  }

  if (Array.isArray(decoded)) {
    for (const item of decoded) {
      if (!isRecord(item)) {
        continue;
      }

      const descriptor = descriptorOf(item);
      const platform = platformOf(item, descriptor);
      const architecture = platform === null ? null : stringField(platform, "architecture");
      if (architecture !== arch) {
        continue;
      }

      const info = manifestInfo(item, descriptor);
      if (info !== null) {
        return info;
      }
    }
    return null;
  }

  if (!isRecord(decoded)) {
    throw new UpdaterError(
      "INTERNAL",
      "unexpected docker manifest output: expected object or array",
    );
  }

  if (Array.isArray(decoded.manifests)) {
    for (const item of decoded.manifests) {
      if (!isRecord(item)) {
        continue;
      }

      const descriptor = descriptorOf(item);
      const platform = platformOf(item, descriptor);
      const architecture = platform === null ? null : stringField(platform, "architecture");
      if (architecture !== arch) {
        continue;
      }

      const info = manifestInfo(item, descriptor);
      if (info !== null) {
        return info;
      }
    }
    return null;
  }

  return manifestInfo(decoded, descriptorOf(decoded));
}

import type { ContainerInfo } from "@/lib/discovery/types";

const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";

export function parseDockerPs(lines: string | string[]): ContainerInfo[] {
  const sourceLines = Array.isArray(lines) ? lines : lines.split(/\r?\n/);
  const containers: ContainerInfo[] = [];

  for (const rawLine of sourceLines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("CONTAINER ID")) {
      continue;
    }

    const parsed = parseJson(line);
    if (!isRecord(parsed)) {
      continue;
    }

    const id = nonEmptyString(parsed.ID) ?? nonEmptyString(parsed.Id) ?? "";
    const name = nonEmptyString(parsed.Names) ?? nonEmptyString(parsed.Name) ?? id;
    if (name.length === 0) {
      continue;
    }

    containers.push({
      id,
      name,
      image: nonEmptyString(parsed.Image) ?? "",
      state: nonEmptyString(parsed.State) ?? nonEmptyString(parsed.Status) ?? "",
      composeProject: parseComposeProject(parsed.Labels ?? parsed.labels),
    });
  }

  return containers;
}

export function parseDockerRepoDigests(json: string): string[] {
  const parsed = parseJson(json);
  const values = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.RepoDigests)
      ? parsed.RepoDigests
      : [];

  const digests: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }

    const trimmed = value.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const separator = trimmed.lastIndexOf("@");
    const digest = separator >= 0 ? trimmed.slice(separator + 1) : trimmed;
    if (digest.length > 0 && !digests.includes(digest)) {
      digests.push(digest);
    }
  }

  return digests;
}

function parseComposeProject(labels: unknown): string | null {
  if (typeof labels === "string") {
    return findLabel(labels.split(","));
  }
  if (isRecord(labels)) {
    return findLabel(Object.entries(labels).map(([key, value]) => `${key}=${String(value)}`));
  }

  return null;
}

function findLabel(entries: string[]): string | null {
  for (const entry of entries) {
    const separator = entry.indexOf("=");
    if (separator < 0) {
      continue;
    }

    if (entry.slice(0, separator).trim() === COMPOSE_PROJECT_LABEL) {
      const value = entry.slice(separator + 1).trim();
      return value.length > 0 ? value : null;
    }
  }

  return null;
}

function parseJson(text: string): unknown {
  if (text.trim().length === 0) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

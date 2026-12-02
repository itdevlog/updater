import path from "node:path";
import type {
  ComposeConfigInfo,
  ComposeProjectInfo,
  ComposeServiceInfo,
} from "@/lib/discovery/types";

const EMPTY_CONFIG: ComposeConfigInfo = {
  name: null,
  services: [],
  buildServices: [],
  images: [],
};

export function parseComposeLs(json: string): ComposeProjectInfo[] {
  const parsed = parseJson(json);
  if (!Array.isArray(parsed)) {
    return [];
  }

  const projects: ComposeProjectInfo[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) {
      continue;
    }

    const name = nonEmptyString(item.Name) ?? nonEmptyString(item.name);
    if (name === null) {
      continue;
    }

    const status = nonEmptyString(item.Status) ?? nonEmptyString(item.status) ?? "";
    const configFiles = parseConfigFiles(item.ConfigFiles ?? item.configFiles);
    projects.push({
      name,
      status,
      configFiles,
      workdir: configFiles[0] ? path.posix.dirname(configFiles[0]) : "",
    });
  }

  return projects;
}

export function parseComposeConfig(json: string): ComposeConfigInfo {
  const parsed = parseJson(json);
  if (!isRecord(parsed)) {
    return { ...EMPTY_CONFIG };
  }

  const name = nonEmptyString(parsed.name) ?? nonEmptyString(parsed.projectName);

  if (!isRecord(parsed.services)) {
    return { ...EMPTY_CONFIG, name };
  }

  const services: ComposeServiceInfo[] = [];
  const buildServices: string[] = [];
  const images: string[] = [];
  const seenImages = new Set<string>();

  for (const [serviceName, value] of Object.entries(parsed.services)) {
    if (!isRecord(value)) {
      continue;
    }

    const image = nonEmptyString(value.image);
    const build = typeof value.build === "string" ? value.build.length > 0 : isRecord(value.build);

    services.push({ name: serviceName, image, build });

    if (build) {
      buildServices.push(serviceName);
    }
    if (image !== null && !seenImages.has(image)) {
      seenImages.add(image);
      images.push(image);
    }
  }

  return { name, services, buildServices, images };
}

function parseConfigFiles(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string").map(trimNonEmpty);
  }
  if (typeof value !== "string") {
    return [];
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return [];
  }
  if (trimmed.startsWith("[")) {
    try {
      return parseConfigFiles(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }

  return trimmed
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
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

function trimNonEmpty(value: string): string {
  return value.trim();
}

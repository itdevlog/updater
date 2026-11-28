import { UpdaterError } from "@/lib/errors";

import type { ComposeConfigInfo, ComposeProjectInfo, ComposeServiceInfo } from "../types";
import { decodeJson, isRecord, stringField } from "./json";

function parseConfigFiles(value: unknown): string[] {
  if (typeof value === "string") {
    return value
      .split(",")
      .map((file) => file.trim())
      .filter((file) => file !== "");
  }

  if (Array.isArray(value)) {
    return value
      .filter((file): file is string => typeof file === "string")
      .map((file) => file.trim())
      .filter((file) => file !== "");
  }

  return [];
}

/**
 * Parses `docker compose ls --all --format json`. `ConfigFiles` is reported by
 * Docker as a comma-separated string; later versions may return an array.
 */
export function parseComposeLs(json: unknown): ComposeProjectInfo[] {
  const decoded = decodeJson(json, "docker compose ls");
  if (decoded === null) {
    return [];
  }
  if (!Array.isArray(decoded)) {
    throw new UpdaterError("INTERNAL", "unexpected docker compose ls output: expected an array");
  }

  const projects: ComposeProjectInfo[] = [];
  for (const item of decoded) {
    if (!isRecord(item)) {
      continue;
    }

    const name = stringField(item, "Name") ?? stringField(item, "name");
    if (name === null || name.trim() === "") {
      continue;
    }

    projects.push({
      name,
      status: stringField(item, "Status") ?? stringField(item, "status") ?? "",
      configFiles: parseConfigFiles(item.ConfigFiles ?? item.configFiles),
    });
  }

  return projects;
}

function parseService(name: string, service: Record<string, unknown>): ComposeServiceInfo {
  const image = stringField(service, "image");
  const build = service.build;

  return {
    name,
    image: image === null || image.trim() === "" ? null : image,
    build: build !== undefined && build !== null,
  };
}

/**
 * Parses `docker compose config --format json`, keeping the project name and
 * the image/build information needed for candidate configuration.
 */
export function parseComposeConfig(json: unknown): ComposeConfigInfo {
  const decoded = decodeJson(json, "docker compose config");
  if (decoded === null) {
    return { name: null, services: [] };
  }
  if (!isRecord(decoded)) {
    throw new UpdaterError("INTERNAL", "unexpected docker compose config output: expected object");
  }

  const name = stringField(decoded, "name");
  const services: ComposeServiceInfo[] = [];

  if (isRecord(decoded.services)) {
    for (const [serviceName, service] of Object.entries(decoded.services)) {
      if (isRecord(service)) {
        services.push(parseService(serviceName, service));
      }
    }
  }

  return {
    name: name === null || name.trim() === "" ? null : name,
    services,
  };
}

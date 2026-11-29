import path from "node:path";

import { parse as parseYaml } from "yaml";

import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { UpdaterError } from "@/lib/errors";
import type { ExecContext } from "@/lib/ssh/types";

import { runDiscoveryCommand, requireSuccess } from "./exec";
import { parseComposeConfig, parseComposeLs } from "./parsers/compose";
import { isRecord } from "./parsers/json";
import type { ComposeConfigInfo, ComposeServiceInfo, FileProbe } from "./types";

const COMPOSE_FILE_MAX_BYTES = 256 * 1024;

/** A Compose project plus the config details needed to build a candidate. */
export interface DiscoveredComposeProject {
  name: string;
  status: string;
  workdir: string;
  configFiles: string[];
  services: ComposeServiceInfo[];
}

export interface ComposeDiscovery {
  projects: DiscoveredComposeProject[];
  warnings: string[];
  /** False when a project had to be skipped, so missing marking is unsafe. */
  complete: boolean;
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function configCommand(workdir: string, configFiles: string[]): string {
  const parts = ["docker", "compose"];
  for (const file of configFiles) {
    parts.push("-f", shellQuote(file));
  }
  parts.push("--project-directory", shellQuote(workdir), "config", "--format", "json");
  return parts.join(" ");
}

async function readComposeFiles(
  probe: FileProbe,
  configFiles: string[],
): Promise<ComposeConfigInfo> {
  let name: string | null = null;
  const services: Record<string, unknown> = {};

  for (const file of configFiles) {
    const text = await probe.read(file, COMPOSE_FILE_MAX_BYTES);
    const parsed: unknown = parseYaml(text);
    if (!isRecord(parsed)) {
      throw new UpdaterError("INTERNAL", `compose file ${file} does not contain a mapping`);
    }

    if (typeof parsed.name === "string" && parsed.name.trim() !== "") {
      name = parsed.name.trim();
    }

    if (isRecord(parsed.services)) {
      for (const [serviceName, service] of Object.entries(parsed.services)) {
        if (!isRecord(service)) {
          continue;
        }
        const existing = services[serviceName];
        services[serviceName] = isRecord(existing) ? { ...existing, ...service } : service;
      }
    }
  }

  return parseComposeConfig({ name, services });
}

async function readProjectConfig(
  ctx: ExecContext,
  probe: FileProbe,
  workdir: string,
  configFiles: string[],
): Promise<{ config: ComposeConfigInfo; warning: string | null }> {
  try {
    const result = await runDiscoveryCommand(ctx, configCommand(workdir, configFiles));
    if (result.code === 0 && result.stdout.trim() !== "") {
      return { config: parseComposeConfig(result.stdout), warning: null };
    }
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    // Fall through to the SFTP/YAML fallback below.
  }

  try {
    return { config: await readComposeFiles(probe, configFiles), warning: null };
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    return {
      config: { name: null, services: [] },
      warning: `compose files could not be read: ${errorText(error)}`,
    };
  }
}

/**
 * Lists Compose projects, resolves each project's config (native JSON output
 * first, SFTP+YAML fallback) and returns one project per workdir. Individual
 * project failures become warnings; a failed `compose ls` propagates so the
 * scan reports that the whole Compose step was unavailable.
 */
export async function discoverCompose(
  ctx: ExecContext,
  probe: FileProbe,
): Promise<ComposeDiscovery> {
  const result = await requireSuccess(
    ctx,
    "docker compose ls --all --format json",
    "docker compose ls",
  );
  const projects = parseComposeLs(result.stdout);
  const discovered: DiscoveredComposeProject[] = [];
  const warnings: string[] = [];
  const seenWorkdirs = new Set<string>();
  let complete = true;

  for (const project of projects) {
    if (project.configFiles.length === 0) {
      complete = false;
      warnings.push(`compose project "${project.name}" reported no config files`);
      continue;
    }

    let configFiles: string[];
    let workdir: string;
    try {
      configFiles = project.configFiles.map((file) => assertSafeAbsolutePath(file, "compose file"));
      const first = configFiles[0];
      if (first === undefined) {
        throw new UpdaterError("INTERNAL", "compose project has no config files");
      }
      workdir = assertSafeAbsolutePath(path.posix.dirname(first), "compose workdir");
    } catch (error) {
      complete = false;
      warnings.push(`compose project "${project.name}": ${errorText(error)}`);
      continue;
    }

    if (seenWorkdirs.has(workdir)) {
      continue;
    }
    seenWorkdirs.add(workdir);

    const { config, warning } = await readProjectConfig(ctx, probe, workdir, configFiles);
    if (warning !== null) {
      warnings.push(`compose project "${project.name}": ${warning}`);
    }

    discovered.push({
      name: project.name,
      status: project.status,
      workdir,
      configFiles,
      services: config.services,
    });
  }

  return { projects: discovered, warnings, complete };
}

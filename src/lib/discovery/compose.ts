import path from "node:path";
import { parse as parseYaml } from "yaml";
import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { parseComposeConfig, parseComposeLs } from "@/lib/discovery/parsers/compose";
import type { ComposeProjectInfo, ScanCoverage } from "@/lib/discovery/types";
import type { ExecContext } from "@/lib/ssh/types";
import {
  DISCOVERY_MAX_FILE_BYTES,
  DISCOVERY_MAX_OUTPUT_BYTES,
  discoveryCommand,
  discoveryExecOptions,
} from "./environment";

const INTERPOLATION_PATTERN = /\$\{/;
const ENV_FILE_PATTERN = /^\s*env_file\s*:/m;
const EXTENDS_PATTERN = /^\s*extends\s*:/m;

export interface DiscoveredComposeProject extends ComposeProjectInfo {
  buildServices: string[];
}

export interface ComposeDiscovery {
  projects: DiscoveredComposeProject[];
  coverage: ScanCoverage;
  warnings: string[];
}

interface FallbackResult {
  buildServices: string[];
  partial: boolean;
  reasons: string[];
}

/**
 * Discovers Compose projects from `docker compose ls`. Project metadata comes
 * from `docker compose config --format json`; older or restricted installs
 * fall back to reading YAML over SFTP and are marked partial when the fallback
 * cannot resolve the effective configuration.
 */
export async function discoverCompose(ctx: ExecContext): Promise<ComposeDiscovery> {
  const warnings: string[] = [];
  let partial = false;
  let listed: ComposeProjectInfo[];

  try {
    const result = await ctx.executor.exec(
      discoveryCommand("docker compose ls --all --format json"),
      discoveryExecOptions(ctx),
    );

    if (result.code !== 0) {
      return {
        projects: [],
        coverage: { status: "failed" },
        warnings: [
          `compose: docker compose ls failed with exit code ${result.code}${
            result.stderr.trim().length > 0 ? `: ${result.stderr.trim()}` : ""
          }`,
        ],
      };
    }

    if (result.truncated === true) {
      partial = true;
      warnings.push("compose: docker compose ls output was truncated");
    }

    const parsed = parseComposeLsOutput(result.stdout);
    if (parsed === null) {
      warnings.push("compose: docker compose ls returned malformed JSON");
      return {
        projects: [],
        coverage: { status: "failed" },
        warnings,
      };
    }

    if (parsed.dropped > 0) {
      partial = true;
      warnings.push(
        `compose: docker compose ls dropped ${parsed.dropped} malformed project row(s)`,
      );
    }
    listed = parsed.projects;
  } catch (error) {
    return {
      projects: [],
      coverage: { status: "failed" },
      warnings: [...warnings, `compose: docker compose ls failed: ${errorMessage(error)}`],
    };
  }

  const projects: DiscoveredComposeProject[] = [];

  for (const project of listed) {
    const workdir = normalizeSafePath(project.workdir);
    if (workdir === null) {
      warnings.push(
        `compose: project "${project.name}" has no absolute normalized workdir; skipped`,
      );
      partial = true;
      continue;
    }

    const configFiles = normalizeConfigFiles(project.configFiles);
    if (configFiles.length === 0) {
      warnings.push(`compose: project "${project.name}" has no readable config file; skipped`);
      partial = true;
      continue;
    }

    let buildServices: string[] = [];
    let projectComplete = true;

    try {
      const command = buildComposeConfigCommand(project.name, configFiles, workdir);
      const result = await ctx.executor.exec(
        discoveryCommand(command),
        discoveryExecOptions(ctx, DISCOVERY_MAX_OUTPUT_BYTES),
      );

      if (result.truncated === true) {
        projectComplete = false;
        partial = true;
        warnings.push(
          `compose: config output for "${project.name}" was truncated; using YAML fallback`,
        );
      } else if (result.code === 0 && isComposeConfigJson(result.stdout)) {
        buildServices = parseComposeConfig(result.stdout).buildServices;
      } else {
        projectComplete = false;
        warnings.push(`compose: config command failed for "${project.name}"; using YAML fallback`);
      }

      if (!projectComplete) {
        const fallback = await readComposeFallback(ctx, configFiles);
        buildServices = fallback.buildServices;
        projectComplete = !fallback.partial;
        pushFallbackWarnings(warnings, project.name, fallback.reasons);
      }
    } catch (error) {
      projectComplete = false;
      warnings.push(
        `compose: config command failed for "${project.name}": ${errorMessage(error)}; using YAML fallback`,
      );
      const fallback = await readComposeFallback(ctx, configFiles);
      buildServices = fallback.buildServices;
      projectComplete = !fallback.partial;
      pushFallbackWarnings(warnings, project.name, fallback.reasons);
    }

    if (!projectComplete) {
      partial = true;
      warnings.push(
        `compose: project "${project.name}" is partial; images/build data may be incomplete`,
      );
    }

    projects.push({
      name: project.name,
      status: project.status,
      configFiles,
      workdir,
      buildServices,
    });
  }

  return {
    projects,
    coverage: { status: partial ? "partial" : "complete" },
    warnings,
  };
}

function buildComposeConfigCommand(
  projectName: string,
  configFiles: string[],
  workdir: string,
): string {
  const args = ["docker", "compose", "-p", shellQuote(projectName)];

  for (const configFile of configFiles) {
    args.push("-f", shellQuote(configFile));
  }

  args.push("--project-directory", shellQuote(workdir), "config", "--format", "json");
  return args.join(" ");
}

async function readComposeFallback(
  ctx: ExecContext,
  configFiles: string[],
): Promise<FallbackResult> {
  const buildServices: string[] = [];
  const reasons: string[] = [];
  let partial = false;

  if (configFiles.length > 1) {
    partial = true;
    reasons.push("multiple config files require Compose merge semantics");
  }

  for (const configFile of configFiles) {
    let text: string;
    try {
      text = await ctx.executor.readFile(configFile, DISCOVERY_MAX_FILE_BYTES);
    } catch {
      partial = true;
      reasons.push(`${configFile} could not be read`);
      continue;
    }

    if (INTERPOLATION_PATTERN.test(text)) {
      partial = true;
      reasons.push(`${configFile} contains variable interpolation`);
    }
    if (ENV_FILE_PATTERN.test(text)) {
      partial = true;
      reasons.push(`${configFile} uses env_file`);
    }
    if (EXTENDS_PATTERN.test(text)) {
      partial = true;
      reasons.push(`${configFile} uses extends`);
    }

    let parsed: unknown;
    try {
      parsed = parseYaml(text);
    } catch {
      partial = true;
      reasons.push(`${configFile} is not valid YAML`);
      continue;
    }

    const services = isRecord(parsed) ? parsed.services : undefined;
    if (!isRecord(services)) {
      partial = true;
      reasons.push(`${configFile} has no services mapping`);
      continue;
    }

    for (const [serviceName, value] of Object.entries(services)) {
      if (!isRecord(value) || !Object.hasOwn(value, "build")) {
        continue;
      }

      const build = value.build;
      if (
        build === true ||
        (typeof build === "string" && build.trim().length > 0) ||
        isRecord(build)
      ) {
        if (!buildServices.includes(serviceName)) {
          buildServices.push(serviceName);
        }
      }
    }
  }

  return { buildServices, partial, reasons };
}

function pushFallbackWarnings(warnings: string[], projectName: string, reasons: string[]): void {
  for (const reason of reasons) {
    warnings.push(`compose: YAML fallback for "${projectName}" is partial: ${reason}`);
  }
}

function normalizeConfigFiles(configFiles: string[]): string[] {
  const result: string[] = [];

  for (const configFile of configFiles) {
    const normalized = normalizeSafePath(configFile);
    if (normalized !== null && !result.includes(normalized)) {
      result.push(normalized);
    }
  }

  return result;
}

function normalizeSafePath(value: string): string | null {
  if (value.trim().length === 0) {
    return null;
  }

  const normalized = path.posix.normalize(value.trim());
  try {
    return assertSafeAbsolutePath(normalized, "compose path");
  } catch {
    return null;
  }
}

interface ComposeLsParse {
  projects: ComposeProjectInfo[];
  dropped: number;
}

function parseComposeLsOutput(text: string): ComposeLsParse | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { projects: [], dropped: 0 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) {
    return null;
  }

  const projects = parseComposeLs(trimmed);
  return { projects, dropped: parsed.length - projects.length };
}

function isComposeConfigJson(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return false;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) && isRecord(parsed.services);
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

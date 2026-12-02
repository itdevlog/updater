import type { ExecOptions, ExecContext } from "@/lib/ssh/types";
import type { EnvironmentInfo } from "@/lib/discovery/types";
import { parseOsRelease } from "@/lib/discovery/parsers/os-release";

export const DISCOVERY_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const DISCOVERY_MAX_FILE_BYTES = 1024 * 1024;

const OS_RELEASE_PATH = "/etc/os-release";
const DOCKER_VERSION_PATTERN = /Docker version\s+([^\s,]+)/i;
const COMPOSE_VERSION_PATTERN = /(?:Docker Compose|docker-compose) version\s+v?([^\s,]+)/i;

export interface EnvironmentScanResult {
  /** Omitted fields mean the probe was unknown and must not overwrite storage. */
  info: Partial<EnvironmentInfo>;
  warnings: string[];
}

/** All discovery commands run under the C locale, as required by the spec. */
export function discoveryCommand(command: string): string {
  return `LC_ALL=C ${command}`;
}

export function discoveryExecOptions(
  ctx: ExecContext,
  maxBytes = DISCOVERY_MAX_OUTPUT_BYTES,
): ExecOptions {
  return {
    timeoutMs: Math.max(1, Math.floor(ctx.timeoutMs)),
    maxBytes,
    signal: ctx.signal,
  };
}

/**
 * Collects the server environment used by the other scanners and persisted on
 * the server row. Every probe is best-effort: one missing tool is reported as
 * unavailable instead of failing the whole scan.
 */
export async function discoverEnvironment(ctx: ExecContext): Promise<EnvironmentScanResult> {
  const warnings: string[] = [];
  const info: Partial<EnvironmentInfo> = {};

  try {
    const text = await ctx.executor.readFile(OS_RELEASE_PATH, DISCOVERY_MAX_FILE_BYTES);
    const os = parseOsRelease(text);
    info.osName = os.name.length > 0 ? os.name : null;
    info.osVersion = os.version.length > 0 ? os.version : null;
  } catch (error) {
    warnings.push(`environment: ${OS_RELEASE_PATH} could not be read: ${errorMessage(error)}`);
  }

  const docker = await commandAvailable(ctx, "docker", warnings);
  if (docker === false) {
    // Docker is authoritatively absent, so the versions cannot exist either.
    info.dockerVersion = null;
    info.composeVersion = null;
  }
  if (docker === true) {
    const dockerVersion = await runVersionCommand(ctx, "docker --version", warnings, "docker");
    if (dockerVersion !== null) {
      info.dockerVersion = dockerVersion;
    }
    const composeVersion = await runVersionCommand(
      ctx,
      "docker compose version",
      warnings,
      "docker compose",
    );
    if (composeVersion !== null) {
      info.composeVersion = composeVersion;
    }
  }

  const systemd = await commandAvailable(ctx, "systemctl", warnings);
  if (systemd !== null) {
    info.systemdAvailable = systemd;
  }
  const apt = await commandAvailable(ctx, "apt-get", warnings);
  if (apt !== null) {
    info.aptAvailable = apt;
  }

  return { info, warnings };
}

/** Returns null when the probe is unknown and must not change persisted state. */
async function commandAvailable(
  ctx: ExecContext,
  command: string,
  warnings: string[],
): Promise<boolean | null> {
  try {
    const result = await ctx.executor.exec(
      discoveryCommand(`command -v ${command}`),
      discoveryExecOptions(ctx),
    );

    if (result.truncated === true) {
      warnings.push(`environment: ${command} availability check output was truncated`);
      return null;
    }
    if (result.code !== 0 && result.code !== 1) {
      warnings.push(`environment: ${command} availability check exited with code ${result.code}`);
      return null;
    }

    return result.code === 0 && result.stdout.trim().length > 0;
  } catch (error) {
    warnings.push(`environment: ${command} availability check failed: ${errorMessage(error)}`);
    return null;
  }
}

/** A null result means the version is unknown; a text result is authoritative. */
async function runVersionCommand(
  ctx: ExecContext,
  command: string,
  warnings: string[],
  label: string,
): Promise<string | null> {
  try {
    const result = await ctx.executor.exec(discoveryCommand(command), discoveryExecOptions(ctx));
    if (result.truncated === true || result.code !== 0) {
      warnings.push(`environment: ${label} version check failed`);
      return null;
    }

    return parseVersion(
      result.stdout,
      label === "docker" ? DOCKER_VERSION_PATTERN : COMPOSE_VERSION_PATTERN,
    );
  } catch (error) {
    warnings.push(`environment: ${label} version check failed: ${errorMessage(error)}`);
    return null;
  }
}

function parseVersion(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  const version = match?.[1]?.trim();

  return version !== undefined && version.length > 0 ? version : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

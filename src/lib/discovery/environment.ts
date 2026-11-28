import type { ExecContext } from "@/lib/ssh/types";
import { UpdaterError } from "@/lib/errors";

import { parseOsRelease } from "./parsers/os-release";
import { runDiscoveryCommand } from "./exec";
import type { OsRelease, ScanEnvironment } from "./types";

export interface EnvironmentScan {
  environment: ScanEnvironment;
  dockerAvailable: boolean;
  composeAvailable: boolean;
  warnings: string[];
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function rethrowIfAborted(ctx: ExecContext, error: unknown): void {
  if (ctx.signal.aborted) {
    throw error;
  }
}

async function availableCommand(ctx: ExecContext, name: string): Promise<boolean> {
  const result = await runDiscoveryCommand(ctx, `command -v ${name}`);
  return result.code === 0 && result.stdout.trim() !== "";
}

/** Extracts the version token from `docker --version` output. */
export function parseDockerVersion(output: string): string | null {
  const text = output.trim();
  if (text === "") {
    return null;
  }
  const match = /Docker version\s+([^\s,]+)/i.exec(text);
  if (match?.[1] !== undefined) {
    return match[1];
  }
  return text.split(/\s+/)[0] ?? null;
}

/** Extracts the version token from `docker compose version` output. */
export function parseComposeVersion(output: string): string | null {
  const text = output.trim();
  if (text === "") {
    return null;
  }
  const match = /version\s+(\S+)/i.exec(text);
  if (match?.[1] !== undefined) {
    return match[1];
  }
  return text.split(/\s+/)[0] ?? null;
}

async function readOsRelease(ctx: ExecContext, warnings: string[]): Promise<OsRelease | null> {
  try {
    const text = await ctx.executor.readFile("/etc/os-release");
    return parseOsRelease(text);
  } catch (error) {
    rethrowIfAborted(ctx, error);
    warnings.push(`environment: failed to read /etc/os-release: ${errorText(error)}`);
    return null;
  }
}

/**
 * Collects the OS and tool availability for one scan. Every probe is isolated:
 * a missing tool or unreadable file produces a warning and a `null`/`false`
 * fact instead of failing the whole scan.
 */
export async function scanEnvironment(ctx: ExecContext): Promise<EnvironmentScan> {
  const warnings: string[] = [];
  const os = await readOsRelease(ctx, warnings);

  let dockerAvailable = false;
  try {
    dockerAvailable = await availableCommand(ctx, "docker");
  } catch (error) {
    rethrowIfAborted(ctx, error);
    warnings.push(`environment: docker probe failed: ${errorText(error)}`);
  }
  if (!dockerAvailable) {
    warnings.push("docker is not available");
  }

  let dockerVersion: string | null = null;
  if (dockerAvailable) {
    try {
      const result = await runDiscoveryCommand(ctx, "docker --version");
      if (result.code === 0) {
        dockerVersion = parseDockerVersion(result.stdout);
      } else {
        warnings.push("docker version check failed");
      }
    } catch (error) {
      rethrowIfAborted(ctx, error);
      warnings.push(`docker version check failed: ${errorText(error)}`);
    }
  }

  let composeAvailable = false;
  let composeVersion: string | null = null;
  if (dockerAvailable) {
    try {
      const result = await runDiscoveryCommand(ctx, "docker compose version");
      if (result.code === 0) {
        composeAvailable = true;
        composeVersion = parseComposeVersion(result.stdout);
      } else {
        warnings.push("docker compose is not available");
      }
    } catch (error) {
      rethrowIfAborted(ctx, error);
      warnings.push(`docker compose version check failed: ${errorText(error)}`);
    }
  }

  let systemdAvailable = false;
  try {
    systemdAvailable = await availableCommand(ctx, "systemctl");
  } catch (error) {
    rethrowIfAborted(ctx, error);
    warnings.push(`environment: systemctl probe failed: ${errorText(error)}`);
  }
  if (!systemdAvailable) {
    warnings.push("systemd is not available");
  }

  let aptAvailable = false;
  try {
    aptAvailable = await availableCommand(ctx, "apt-get");
  } catch (error) {
    rethrowIfAborted(ctx, error);
    warnings.push(`environment: apt-get probe failed: ${errorText(error)}`);
  }
  if (!aptAvailable) {
    warnings.push("apt-get is not available");
  }

  return {
    environment: {
      os,
      dockerVersion,
      composeVersion,
      systemdAvailable,
      aptAvailable,
    },
    dockerAvailable,
    composeAvailable,
    warnings,
  };
}

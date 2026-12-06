import path from "node:path";
import { shellQuote } from "@/lib/domain/command";
import { parseSystemctlShow, parseSystemctlUnits } from "@/lib/discovery/parsers/systemd";
import type { ScanCoverage, SystemdUnitDetails, SystemdUnitInfo } from "@/lib/discovery/types";
import type { ExecContext } from "@/lib/ssh/types";
import { torrServerWorkingDirectory } from "./torrserver";
import { discoveryCommand, discoveryExecOptions } from "./environment";

const MAX_SHOW_BYTES = 256 * 1024;
const SYSTEM_PATH_ROOTS = ["/usr", "/lib", "/etc"];
const SHOW_PROPERTIES = [
  "Id",
  "WorkingDirectory",
  "ActiveState",
  "SubState",
  "ExecMainStartTimestamp",
  "FragmentPath",
  "ExecStart",
  "User",
].join(",");

export interface DiscoveredSystemdUnit extends SystemdUnitInfo {
  workingDirectory: string;
  fragmentPath: string | null;
  execStart: string | null;
  user: string | null;
}

export interface SystemdDiscovery {
  units: DiscoveredSystemdUnit[];
  coverage: ScanCoverage;
  warnings: string[];
}

/**
 * Lists all loaded services, including stopped ones, and enriches each one with
 * its working directory. `--all` is required for authoritative coverage: a
 * state-filtered listing would make an existing stopped unit look missing.
 * Units owned by the OS or without a working directory are not service
 * candidates; units inside a git repo are attached to that repo during dedup.
 */
export async function discoverSystemd(ctx: ExecContext): Promise<SystemdDiscovery> {
  const warnings: string[] = [];
  let partial = false;
  let listed: SystemdUnitInfo[];

  try {
    const result = await ctx.executor.exec(
      discoveryCommand("systemctl list-units --type=service --all --no-legend --plain --no-pager"),
      discoveryExecOptions(ctx),
    );

    if (result.code !== 0) {
      return {
        units: [],
        coverage: { status: "failed" },
        warnings: [
          `systemd: systemctl list-units failed with exit code ${result.code}${
            result.stderr.trim().length > 0 ? `: ${result.stderr.trim()}` : ""
          }`,
        ],
      };
    }

    if (result.truncated === true) {
      partial = true;
      warnings.push("systemd: systemctl list-units output was truncated");
    }

    listed = parseSystemctlUnits(result.stdout);
    const rows = countSystemdRows(result.stdout);
    const dropped = Math.max(0, rows - listed.length);

    if (rows > 0 && listed.length === 0) {
      partial = true;
      warnings.push("systemd: systemctl list-units returned no parsable service rows");
    } else if (dropped > 0) {
      partial = true;
      warnings.push(`systemd: systemctl list-units dropped ${dropped} malformed service row(s)`);
    }
  } catch (error) {
    return {
      units: [],
      coverage: { status: "failed" },
      warnings: [...warnings, `systemd: systemctl list-units failed: ${errorMessage(error)}`],
    };
  }

  const units: DiscoveredSystemdUnit[] = [];
  const seen = new Set<string>();

  for (const unit of listed) {
    if (seen.has(unit.unit)) {
      continue;
    }
    seen.add(unit.unit);

    let details: SystemdUnitDetails;
    try {
      const result = await ctx.executor.exec(
        discoveryCommand(`systemctl show ${shellQuote(unit.unit)} --property=${SHOW_PROPERTIES}`),
        discoveryExecOptions(ctx, MAX_SHOW_BYTES),
      );

      if (result.code !== 0) {
        partial = true;
        warnings.push(`systemd: inspecting ${unit.unit} failed with exit code ${result.code}`);
        continue;
      }

      if (result.truncated === true) {
        partial = true;
        warnings.push(`systemd: inspection output for ${unit.unit} was truncated`);
      }

      details = parseSystemctlShow(result.stdout);
    } catch (error) {
      partial = true;
      warnings.push(`systemd: inspecting ${unit.unit} failed: ${errorMessage(error)}`);
      continue;
    }

    const workingDirectory =
      normalizeWorkingDirectory(details.workingDirectory) ??
      torrServerWorkingDirectory(details.execStart);
    if (workingDirectory === null || isSystemPath(workingDirectory)) {
      continue;
    }

    units.push({
      ...unit,
      workingDirectory,
      fragmentPath: details.fragmentPath,
      execStart: details.execStart,
      user: details.user,
    });
  }

  return {
    units,
    coverage: { status: partial ? "partial" : "complete" },
    warnings,
  };
}

const SYSTEMD_NOISE = [
  /^Legend:/,
  /^\d+\s+loaded units listed\.?$/,
  /^To show all installed unit files/,
  /^UNIT\s+LOAD\s+ACTIVE\s+SUB\s+DESCRIPTION$/,
];

function countSystemdRows(text: string): number {
  let count = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[●*]\s*/, "");
    if (line.length === 0 || SYSTEMD_NOISE.some((pattern) => pattern.test(line))) {
      continue;
    }
    count += 1;
  }

  return count;
}

function normalizeWorkingDirectory(value: string | null): string | null {
  if (value === null || value.trim().length === 0) {
    return null;
  }

  const normalized = path.posix.normalize(value.trim());
  return normalized.startsWith("/") ? normalized : null;
}

function isSystemPath(workingDirectory: string): boolean {
  return SYSTEM_PATH_ROOTS.some(
    (prefix) => workingDirectory === prefix || workingDirectory.startsWith(`${prefix}/`),
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

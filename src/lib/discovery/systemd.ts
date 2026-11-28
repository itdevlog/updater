import { shellQuote } from "@/lib/domain/command";
import { UpdaterError } from "@/lib/errors";
import type { ExecContext } from "@/lib/ssh/types";

import { requireSuccess } from "./exec";
import { parseSystemctlShow, parseSystemctlUnits } from "./parsers/systemd";
import type { SystemdUnitInfo } from "./types";

const EXCLUDED_ROOTS = ["/usr", "/lib", "/etc"] as const;
const SHOW_CHUNK_SIZE = 32;

/** True for system directories that never contain a user-managed service. */
export function isExcludedSystemdWorkingDirectory(workdir: string): boolean {
  return EXCLUDED_ROOTS.some((root) => workdir === root || workdir.startsWith(`${root}/`));
}

/**
 * A unit is actionable only when systemd reports a non-empty WorkingDirectory
 * outside `/usr`, `/lib` and `/etc`. Units without a workdir cannot be matched
 * to a repository and would only add noise.
 */
export function shouldIncludeSystemdUnit(unit: SystemdUnitInfo): boolean {
  const workdir = unit.workingDirectory?.trim() ?? "";
  if (workdir === "") {
    return false;
  }
  return !isExcludedSystemdWorkingDirectory(workdir);
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function showCommand(units: SystemdUnitInfo[]): string {
  const parts = [
    "systemctl",
    "show",
    "--no-pager",
    "--property=Id,FragmentPath,WorkingDirectory,ExecStart",
  ];
  for (const unit of units) {
    parts.push(shellQuote(unit.unit));
  }
  return parts.join(" ");
}

function mergeDetails(listed: SystemdUnitInfo[], detailed: SystemdUnitInfo[]): SystemdUnitInfo[] {
  const byUnit = new Map(detailed.map((unit) => [unit.unit, unit]));

  return listed.map((unit) => {
    const detail = byUnit.get(unit.unit);
    if (detail === undefined) {
      return unit;
    }
    return {
      ...unit,
      fragmentPath: detail.fragmentPath,
      workingDirectory: detail.workingDirectory,
      execStart: detail.execStart,
    };
  });
}

/**
 * Discovers running systemd services and enriches them with `systemctl show`
 * metadata in bounded chunks. A failed `show` chunk is a warning; the overall
 * `list-units` failure propagates to the scan step.
 */
export async function discoverSystemd(
  ctx: ExecContext,
): Promise<{ units: SystemdUnitInfo[]; warnings: string[]; complete: boolean }> {
  const list = await requireSuccess(
    ctx,
    "systemctl list-units --type=service --state=running --no-legend --plain --no-pager",
    "systemctl list-units",
  );

  const seen = new Set<string>();
  const listed = parseSystemctlUnits(list.stdout).filter((unit) => {
    if (unit.active !== "active" || seen.has(unit.unit)) {
      return false;
    }
    seen.add(unit.unit);
    return true;
  });

  const warnings: string[] = [];
  let detailed: SystemdUnitInfo[] = [];
  let complete = true;

  for (let index = 0; index < listed.length; index += SHOW_CHUNK_SIZE) {
    const chunk = listed.slice(index, index + SHOW_CHUNK_SIZE);
    try {
      const result = await requireSuccess(ctx, showCommand(chunk), "systemctl show");
      detailed = detailed.concat(parseSystemctlShow(result.stdout));
    } catch (error) {
      if (ctx.signal.aborted) {
        throw error;
      }
      complete = false;
      warnings.push(`systemd show failed: ${errorText(error)}`);
    }
  }

  return {
    units: mergeDetails(listed, detailed).filter(shouldIncludeSystemdUnit),
    warnings,
    complete,
  };
}

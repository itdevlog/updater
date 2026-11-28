import type { SystemdUnitInfo } from "../types";

const LEGEND = /^UNIT\s+LOAD\s+ACTIVE\s+SUB\s+DESCRIPTION$/i;

function unitFromListLine(line: string): SystemdUnitInfo | null {
  // systemctl prefixes notable units with `●` (failed) or `*`.
  const cleaned = line.replace(/^[●*×]\s*/, "");
  const parts = cleaned.split(/\s+/);
  if (parts.length < 4) {
    return null;
  }

  const [unit, load, active, sub, ...description] = parts;
  if (unit === undefined || !unit.includes(".")) {
    return null;
  }

  return {
    unit,
    load: load ?? null,
    active: active ?? null,
    sub: sub ?? null,
    description: description.length === 0 ? null : description.join(" "),
    fragmentPath: null,
    workingDirectory: null,
    execStart: null,
  };
}

/**
 * Parses `systemctl list-units --no-legend --plain` rows. The description may
 * contain spaces, so only the first four columns are split off.
 */
export function parseSystemctlUnits(text: string): SystemdUnitInfo[] {
  const units: SystemdUnitInfo[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || LEGEND.test(line)) {
      continue;
    }

    const unit = unitFromListLine(line);
    if (unit !== null) {
      units.push(unit);
    }
  }

  return units;
}

/**
 * Parses `systemctl show` blocks separated by blank lines. Empty properties
 * become `null`. Unit status fields are left empty because they come from
 * `list-units` and callers merge both views by unit name.
 */
export function parseSystemctlShow(text: string): SystemdUnitInfo[] {
  const units: SystemdUnitInfo[] = [];

  for (const block of text.split(/\n\s*\n/)) {
    const properties = new Map<string, string>();

    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === "") {
        continue;
      }

      const separator = line.indexOf("=");
      if (separator <= 0) {
        continue;
      }
      properties.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    }

    const unit = properties.get("Id") ?? properties.get("Unit") ?? properties.get("Name");
    if (unit === undefined || unit === "") {
      continue;
    }

    const value = (key: string): string | null => {
      const property = properties.get(key);
      return property === undefined || property === "" ? null : property;
    };

    units.push({
      unit,
      load: null,
      active: null,
      sub: null,
      description: null,
      fragmentPath: value("FragmentPath"),
      workingDirectory: value("WorkingDirectory"),
      execStart: value("ExecStart"),
    });
  }

  return units;
}

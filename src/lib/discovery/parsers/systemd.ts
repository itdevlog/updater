import type { SystemdUnitDetails, SystemdUnitInfo } from "@/lib/discovery/types";

const LEADING_BULLET = /^[●*]\s*/;

export function parseSystemctlUnits(text: string): SystemdUnitInfo[] {
  const units: SystemdUnitInfo[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(LEADING_BULLET, "");
    if (line.length === 0) {
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length < 4) {
      continue;
    }

    const [unit, load, active, sub, ...descriptionParts] = parts;
    if (!unit.includes(".")) {
      continue;
    }

    units.push({
      unit,
      load,
      active,
      sub,
      description: descriptionParts.join(" "),
    });
  }

  return units;
}

export function parseSystemctlShow(text: string): SystemdUnitDetails {
  const values = new Map<string, string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }

    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }

    values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }

  return {
    id: valueOrNull(values.get("Id")),
    workingDirectory: valueOrNull(values.get("WorkingDirectory")),
    activeState: valueOrNull(values.get("ActiveState")),
    subState: valueOrNull(values.get("SubState")),
    execMainStartTimestamp: valueOrNull(values.get("ExecMainStartTimestamp")),
    fragmentPath: valueOrNull(values.get("FragmentPath")),
  };
}

function valueOrNull(value: string | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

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
    execStart: parseExecStart(valueOrNull(values.get("ExecStart"))),
    user: valueOrNull(values.get("User")),
  };
}

/**
 * `systemctl show` renders ExecStart as
 * `{ path=/opt/app/bin ; argv[]=/opt/app/bin --flag ; ... }`. Only the
 * executable path is needed, and an unparseable value stays null so discovery
 * never guesses a command from arguments.
 */
function parseExecStart(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  const pathMatch = /(?:^|[\s{;])path=([^;}\n]+)/.exec(value);
  if (pathMatch?.[1] !== undefined) {
    return valueOrNull(pathMatch[1].trim());
  }

  const trimmed = value.trim();
  const quoted = /^(["'])(.*?)\1(?:\s|$)/.exec(trimmed);
  if (quoted?.[2] !== undefined) {
    return valueOrNull(quoted[2]);
  }

  const token = trimmed.split(/\s+/)[0];
  if (token === undefined || token.startsWith("{") || token.startsWith("[")) {
    return null;
  }

  return valueOrNull(token.replace(/^['"]|['"]$/g, ""));
}

function valueOrNull(value: string | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

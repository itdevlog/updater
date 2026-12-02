import type { PackageUpdateInfo } from "@/lib/discovery/types";

const INST_LINE = /^Inst\s+(\S+)(?:\s+\[([^\]]*)\])?\s+\(([^\s)]+)\s*([^)]*)\)/;

export function parseAptSimulation(text: string): PackageUpdateInfo[] {
  const updates: PackageUpdateInfo[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const match = INST_LINE.exec(rawLine.trim());
    if (match === null) {
      continue;
    }

    const [, packageName, currentVersion, newVersion, source] = match;
    const current = currentVersion?.trim() ?? "";
    if (!packageName || !newVersion || current.length === 0) {
      continue;
    }

    updates.push({
      package: packageName,
      currentVersion: current,
      newVersion,
      isSecurity: /security/i.test(source ?? ""),
    });
  }

  return updates;
}

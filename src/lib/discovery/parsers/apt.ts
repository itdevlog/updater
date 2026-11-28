import type { PackageUpdateInfo } from "../types";

const INST_LINE = /^Inst\s+(\S+)\s+(?:\[([^\]]*)\]\s+)?\((\S+)(?:\s+([^)]*))?\)\s*$/;

/**
 * Parses `apt-get -s ...` output. Only `Inst` lines describe upgrades; other
 * simulation lines (`Conf`, `Remv`, headers) are ignored. Security origins
 * such as `Debian-Security`/`noble-security` set `isSecurity`.
 */
export function parseAptSimulation(text: string): PackageUpdateInfo[] {
  const updates: PackageUpdateInfo[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("Inst ")) {
      continue;
    }

    const match = INST_LINE.exec(line);
    if (match === null) {
      continue;
    }

    const packageName = match[1];
    const newVersion = match[3];
    if (packageName === undefined || newVersion === undefined) {
      continue;
    }

    const currentVersion = match[2]?.trim();
    const origin = match[4] ?? "";

    updates.push({
      package: packageName,
      currentVersion: currentVersion === undefined || currentVersion === "" ? null : currentVersion,
      newVersion,
      isSecurity: /security/i.test(origin),
    });
  }

  return updates;
}

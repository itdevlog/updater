import { UpdaterError } from "@/lib/errors";

import type { PackageUpdateInfo } from "../types";

// Apt may append annotations after the origin block, e.g. `[]` or
// `[perl:amd64 ]`, so trailing text after the closing parenthesis is allowed.
const INST_LINE = /^Inst\s+(\S+)\s+(?:\[([^\]]*)\]\s+)?\((\S+)(?:\s+([^)]*))?\)(?:\s+.*)?$/;

/**
 * Parses `apt-get -s ...` output. Only `Inst` lines describe upgrades; other
 * simulation lines (`Conf`, `Remv`, headers) are ignored. Security origins
 * such as `Debian-Security`/`noble-security` set `isSecurity`. An `Inst` line
 * that cannot be parsed throws instead of silently hiding a pending update.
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
      throw new UpdaterError(
        "INTERNAL",
        `failed to parse apt simulation line: ${JSON.stringify(line)}`,
      );
    }

    const packageName = match[1];
    const newVersion = match[3];
    if (packageName === undefined || newVersion === undefined) {
      throw new UpdaterError(
        "INTERNAL",
        `failed to parse apt simulation line: ${JSON.stringify(line)}`,
      );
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

/**
 * The canonical apt simulation parser lives in discovery. Apt check/apply
 * consume it through this module so there is exactly one parsing contract.
 */
export { parseAptSimulation } from "@/lib/discovery/parsers/apt";
export type { PackageUpdateInfo } from "@/lib/discovery/types";

const LOCK_PATTERNS = [
  /could not get lock/i,
  /unable to acquire the dpkg frontend lock/i,
  /dpkg frontend lock/i,
  /is another process using it/i,
  /lock-frontend/i,
];

/** Detects a dpkg/apt lock conflict in command output. */
export function isAptLockError(output: string): boolean {
  return LOCK_PATTERNS.some((pattern) => pattern.test(output));
}

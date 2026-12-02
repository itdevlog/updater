import type { ScanNetwork } from "@/lib/domain/settings";
import type { ServerDto } from "./types";

export const MANUAL_TAB = "manual";
export const NETWORK_TAB = "network";

export type ServerFormTab = typeof MANUAL_TAB | typeof NETWORK_TAB;

/** A network scan is only offered while adding a server, never while editing. */
export function serverFormShowsScanTab(server: ServerDto | null): boolean {
  return server === null;
}

export function scanTargetLabel(target: ScanNetwork): string {
  return `${target.cidr}:${target.port}`;
}

/**
 * Selecting a scan result only fills the manual form. It deliberately does not
 * probe, authenticate or save anything; the administrator still confirms the
 * host key through the normal flow.
 */
export function selectScannedHost(
  current: { name: string },
  candidate: { host: string; port: number },
): { tab: typeof MANUAL_TAB; name: string; host: string; port: number } {
  return {
    tab: MANUAL_TAB,
    name: current.name.trim().length === 0 ? candidate.host : current.name,
    host: candidate.host,
    port: candidate.port,
  };
}

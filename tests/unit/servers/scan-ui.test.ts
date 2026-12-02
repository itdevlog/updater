import { describe, expect, it } from "vitest";
import {
  MANUAL_TAB,
  scanTargetLabel,
  selectScannedHost,
  serverFormShowsScanTab,
} from "@/lib/servers/scan-ui";
import type { ServerDto } from "@/lib/servers/types";

function server(): ServerDto {
  return {
    id: "server-1",
    name: "web",
    host: "192.168.1.10",
    port: 22,
    username: "root",
    keyFile: "id_ed25519",
    authMethod: "key",
    hasPassword: false,
    hostKeyFingerprint: null,
    tags: [],
    osName: null,
    osVersion: null,
    dockerVersion: null,
    composeVersion: null,
    systemdAvailable: false,
    aptAvailable: false,
    status: "unknown",
    lastSeenAt: null,
    lastError: null,
    packagesCheckedAt: null,
    rebootRequired: false,
    lastCheckAt: null,
    lastAptCheckAt: null,
    lastSuccessfulCheckAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("server form scan UI", () => {
  it("shows the network scan tab only for a new server", () => {
    expect(serverFormShowsScanTab(null)).toBe(true);
    expect(serverFormShowsScanTab(server())).toBe(false);
  });

  it("labels a configured scan target as CIDR:PORT", () => {
    expect(scanTargetLabel({ cidr: "192.168.1.0/24", port: 22 })).toBe("192.168.1.0/24:22");
  });

  it("selects a scanned host, fills an empty name and returns to the manual tab", () => {
    expect(selectScannedHost({ name: "  " }, { host: "192.168.1.110", port: 2222 })).toEqual({
      tab: MANUAL_TAB,
      name: "192.168.1.110",
      host: "192.168.1.110",
      port: 2222,
    });
  });

  it("keeps an existing name when selecting a scanned host", () => {
    expect(
      selectScannedHost({ name: " production " }, { host: "192.168.1.110", port: 22 }),
    ).toEqual({
      tab: MANUAL_TAB,
      name: " production ",
      host: "192.168.1.110",
      port: 22,
    });
  });
});

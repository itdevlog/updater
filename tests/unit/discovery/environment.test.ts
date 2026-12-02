import { describe, expect, it } from "vitest";
import { discoverEnvironment } from "@/lib/discovery/environment";
import { persistScanResult } from "@/lib/discovery/persist";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import { createTestDb } from "../../helpers/db";
import { fakeCtx } from "../../helpers/fake-executor";

const OS_RELEASE = 'ID=debian\nVERSION_ID="12"\nPRETTY_NAME="Debian 12"\n';

describe("environment discovery tri-state", () => {
  it("omits a field whose probe threw instead of reporting it unavailable", async () => {
    const ctx = fakeCtx({
      files: { "/etc/os-release": OS_RELEASE },
      commands: [
        [
          /command -v/,
          () => {
            throw new Error("connection reset");
          },
        ],
      ],
    });

    const result = await discoverEnvironment(ctx);

    expect(result.info.osName).toBe("debian");
    expect(result.info.osVersion).toBe("12");
    expect(result.info).not.toHaveProperty("systemdAvailable");
    expect(result.info).not.toHaveProperty("aptAvailable");
    expect(result.info).not.toHaveProperty("dockerVersion");
    expect(result.warnings.some((warning) => warning.includes("connection reset"))).toBe(true);
  });

  it("reports an authoritative command -v miss as unavailable", async () => {
    const ctx = fakeCtx({
      files: { "/etc/os-release": OS_RELEASE },
      commands: [
        [/command -v docker/, { code: 1 }],
        [/command -v systemctl/, { code: 1 }],
        [/command -v apt-get/, { code: 1 }],
      ],
    });

    const result = await discoverEnvironment(ctx);

    expect(result.info).toMatchObject({
      systemdAvailable: false,
      aptAvailable: false,
      dockerVersion: null,
    });
  });

  it("preserves known persisted metadata when a later probe is unknown", () => {
    const database = createTestDb();
    const server = createServer(database, {
      name: "env-server",
      host: "192.0.2.50",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"f".repeat(43)}`,
      osName: "Debian",
      osVersion: "11",
      dockerVersion: "26.1.0",
      composeVersion: "2.27.0",
      systemdAvailable: true,
      aptAvailable: true,
    });

    persistScanResult(
      database,
      server.id,
      {
        candidates: [],
        coverage: {},
        warnings: [],
        environment: { osName: "Debian" },
      },
      1_000,
    );

    expect(getServer(database, server.id)).toMatchObject({
      osName: "Debian",
      osVersion: "11",
      dockerVersion: "26.1.0",
      composeVersion: "2.27.0",
      systemdAvailable: true,
      aptAvailable: true,
    });
  });

  it("persists an authoritative false without disabling anything else", () => {
    const database = createTestDb();
    const server = createServer(database, {
      name: "env-server-2",
      host: "192.0.2.51",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"a".repeat(43)}`,
      systemdAvailable: true,
      aptAvailable: true,
      dockerVersion: "26.1.0",
    });

    persistScanResult(
      database,
      server.id,
      {
        candidates: [],
        coverage: {},
        warnings: [],
        environment: { aptAvailable: false },
      },
      1_000,
    );

    expect(getServer(database, server.id)).toMatchObject({
      aptAvailable: false,
      systemdAvailable: true,
      dockerVersion: "26.1.0",
    });
  });
});

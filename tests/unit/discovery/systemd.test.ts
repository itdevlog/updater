import { describe, expect, it } from "vitest";
import { persistScanResult } from "@/lib/discovery/persist";
import { discoverSystemd } from "@/lib/discovery/systemd";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import {
  getServiceRow,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import { createTestDb } from "../../helpers/db";
import { fakeCtx } from "../../helpers/fake-executor";

const LIST_OUTPUT = [
  "  api.service loaded active running API service",
  "  worker.service loaded inactive dead Background worker",
  "",
  "2 loaded units listed.",
].join("\n");

function showOutput(unit: string, activeState: string): string {
  return [
    `Id=${unit}`,
    "WorkingDirectory=/srv/app",
    `ActiveState=${activeState}`,
    "SubState=running",
    "ExecMainStartTimestamp=Mon 2026-01-01 00:00:00 UTC",
    `FragmentPath=/etc/systemd/system/${unit}`,
    "",
  ].join("\n");
}

function ctx() {
  return fakeCtx({
    commands: [
      [/systemctl list-units/, { stdout: LIST_OUTPUT }],
      [/systemctl show 'api.service'/, { stdout: showOutput("api.service", "active") }],
      [/systemctl show 'worker.service'/, { stdout: showOutput("worker.service", "inactive") }],
    ],
  });
}

describe("systemd discovery", () => {
  it("lists stopped units with --all so an existing but inactive unit is not missing", async () => {
    const context = ctx();
    const result = await discoverSystemd(context);

    expect(context.commands[0]).toContain("--all");
    expect(context.commands[0]).not.toContain("--state=running");
    expect(result.coverage.status).toBe("complete");
    expect(result.units.map((unit) => unit.unit)).toEqual(["api.service", "worker.service"]);
    expect(result.warnings).toEqual([]);
  });

  it("does not mark an existing stopped unit missing after applying the scan result", async () => {
    const database = createTestDb();
    const server = createServer(database, {
      name: "systemd-server",
      host: "192.0.2.40",
      username: "root",
      keyFile: "id_ed25519",
      hostKeyFingerprint: `SHA256:${"e".repeat(43)}`,
    });
    const discovered = upsertDiscoveredService(
      database,
      server.id,
      {
        type: "systemd",
        name: "worker.service",
        identifier: "worker.service",
        path: "/srv/app",
        config: { unit: "worker.service", repoPath: null, updateCommand: null },
      },
      1_000,
    ).service;
    setServiceState(database, discovered.id, "enabled");

    const systemd = await discoverSystemd(ctx());
    persistScanResult(
      database,
      server.id,
      {
        candidates: systemd.units.map((unit) => ({
          type: "systemd",
          name: unit.unit,
          identifier: unit.unit,
          path: unit.workingDirectory,
          config: { unit: unit.unit, repoPath: null, updateCommand: null },
        })),
        coverage: { systemd: systemd.coverage },
        warnings: systemd.warnings,
      },
      2_000,
    );

    expect(getServiceRow(database, discovered.id)?.state).toBe("enabled");
    expect(getServer(database, server.id)?.status).toBe("online");
  });
});

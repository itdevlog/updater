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
    expect(context.commands[1]).toContain("ExecStart");
    expect(context.commands[1]).toContain("User");
  });

  it("carries the parsed ExecStart and User into discovered units", async () => {
    const context = fakeCtx({
      commands: [
        [
          /systemctl list-units/,
          { stdout: "torrserver.service loaded active running TorrServer\n" },
        ],
        [
          /systemctl show 'torrserver.service'/,
          {
            stdout: [
              "Id=torrserver.service",
              "WorkingDirectory=/opt/torrserver",
              "ActiveState=active",
              "SubState=running",
              "ExecMainStartTimestamp=Mon 2026-01-01 00:00:00 UTC",
              "FragmentPath=/etc/systemd/system/torrserver.service",
              "User=torrserver",
              "ExecStart={ path=/opt/torrserver/TorrServer-linux-amd64 ; argv[]=/opt/torrserver/TorrServer-linux-amd64 ; ignore_errors=no }",
              "",
            ].join("\n"),
          },
        ],
      ],
    });

    const result = await discoverSystemd(context);

    expect(result.units[0]).toMatchObject({
      unit: "torrserver.service",
      workingDirectory: "/opt/torrserver",
      execStart: "/opt/torrserver/TorrServer-linux-amd64",
      user: "torrserver",
    });
  });

  it("falls back to the official TorrServer ExecStart directory without WorkingDirectory", async () => {
    const context = fakeCtx({
      commands: [
        [
          /systemctl list-units/,
          {
            stdout: [
              "torrserver.service loaded active running TorrServer",
              "orphan.service loaded active running Orphan",
            ].join("\n"),
          },
        ],
        [
          /systemctl show 'torrserver.service'/,
          {
            stdout: [
              "Id=torrserver.service",
              "ActiveState=active",
              "SubState=running",
              "User=root",
              "ExecStart={ path=/opt/torrserver/TorrServer-linux-amd64 ; argv[]=/opt/torrserver/TorrServer-linux-amd64 ; ignore_errors=no }",
            ].join("\n"),
          },
        ],
        [
          /systemctl show 'orphan.service'/,
          {
            stdout: [
              "Id=orphan.service",
              "ActiveState=active",
              "SubState=running",
              "ExecStart={ path=/usr/local/bin/orphan ; argv[]=/usr/local/bin/orphan ; ignore_errors=no }",
            ].join("\n"),
          },
        ],
      ],
    });

    const result = await discoverSystemd(context);

    expect(result.units).toHaveLength(1);
    expect(result.units[0]).toMatchObject({
      unit: "torrserver.service",
      workingDirectory: "/opt/torrserver",
      execStart: "/opt/torrserver/TorrServer-linux-amd64",
    });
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

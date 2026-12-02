import { describe, expect, it } from "vitest";
import { privilegedCommand } from "@/lib/domain/command";
import { buildComposeRestartCommand, buildStructuredRestart } from "@/lib/domain/restart";
import type { ComposeConfig } from "@/lib/domain/service-config";

const COMPOSE: ComposeConfig = {
  projectName: "web app",
  configFiles: ["/srv/web app/compose.yml", "/srv/web app/compose.override.yml"],
  workdir: "/srv/web app",
  buildServices: ["api"],
};

describe("buildStructuredRestart", () => {
  it("clears every restart field for no target", () => {
    expect(buildStructuredRestart(null)).toEqual({
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    });
  });

  it("builds a shell-quoted systemd restart command for both root and non-root", () => {
    expect(buildStructuredRestart("systemd", { systemdUnit: "api's.service" })).toEqual({
      restartCommand: privilegedCommand("systemctl restart 'api'\\''s.service'"),
      restartKind: "systemd",
      systemdUnit: "api's.service",
      composeProject: null,
    });
  });

  it("keeps the same conditional command regardless of the isRoot hint", () => {
    const command = buildStructuredRestart("systemd", {
      systemdUnit: "api.service",
      isRoot: true,
    }).restartCommand;

    expect(command).toBe(privilegedCommand("systemctl restart 'api.service'"));
    expect(command).toBe(
      buildStructuredRestart("systemd", { systemdUnit: "api.service", isRoot: false })
        .restartCommand,
    );
  });

  it("keeps the selected systemd kind while the unit is still empty", () => {
    expect(buildStructuredRestart("systemd", { systemdUnit: null })).toEqual({
      restartCommand: null,
      restartKind: "systemd",
      systemdUnit: null,
      composeProject: null,
    });
    expect(buildStructuredRestart("systemd", { systemdUnit: "   " })).toEqual({
      restartCommand: null,
      restartKind: "systemd",
      systemdUnit: null,
      composeProject: null,
    });
  });

  it("builds the unambiguous discovery-compatible compose command", () => {
    expect(
      buildStructuredRestart("compose", {
        composeProject: COMPOSE.projectName,
        composeConfigFiles: COMPOSE.configFiles,
        composeWorkdir: COMPOSE.workdir,
      }),
    ).toEqual({
      restartCommand:
        "docker compose -p 'web app' -f '/srv/web app/compose.yml' -f '/srv/web app/compose.override.yml' --project-directory '/srv/web app' up -d",
      restartKind: "compose",
      systemdUnit: null,
      composeProject: "web app",
    });
  });

  it("keeps the selected compose kind but refuses an incomplete command", () => {
    expect(buildStructuredRestart("compose", { composeProject: "web" })).toEqual({
      restartCommand: null,
      restartKind: "compose",
      systemdUnit: null,
      composeProject: "web",
    });
    expect(
      buildStructuredRestart("compose", {
        composeProject: "web",
        composeConfigFiles: ["/srv/web/compose.yml"],
        composeWorkdir: "",
      }),
    ).toEqual({
      restartCommand: null,
      restartKind: "compose",
      systemdUnit: null,
      composeProject: "web",
    });
  });

  it("accepts a complete compose config object", () => {
    expect(buildStructuredRestart("compose", { composeConfig: COMPOSE }).restartCommand).toBe(
      "docker compose -p 'web app' -f '/srv/web app/compose.yml' -f '/srv/web app/compose.override.yml' --project-directory '/srv/web app' up -d",
    );
  });

  it("keeps the custom kind and stores only a non-empty command", () => {
    expect(buildStructuredRestart("custom", { customCommand: "  systemctl reload api  " })).toEqual(
      {
        restartCommand: "systemctl reload api",
        restartKind: "custom",
        systemdUnit: null,
        composeProject: null,
      },
    );
    expect(buildStructuredRestart("custom", { customCommand: "   " })).toEqual({
      restartCommand: null,
      restartKind: "custom",
      systemdUnit: null,
      composeProject: null,
    });
  });
});

describe("buildComposeRestartCommand", () => {
  it("uses project name, every config file and the project directory", () => {
    expect(buildComposeRestartCommand(COMPOSE)).toBe(
      "docker compose -p 'web app' -f '/srv/web app/compose.yml' -f '/srv/web app/compose.override.yml' --project-directory '/srv/web app' up -d",
    );
  });
});

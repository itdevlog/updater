import { describe, expect, it } from "vitest";

import { shellQuote } from "@/lib/domain/command";
import type { SystemdConfig } from "@/lib/domain/service-config";
import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import { strategyFor } from "@/lib/updaters";
import { previewSystemd } from "@/lib/updaters/systemd";

import { fakeCtx, type FakeCommandSpec } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function systemdService(config: Partial<SystemdConfig> = {}): Service {
  const merged: SystemdConfig = {
    unit: "api.service",
    repoPath: null,
    updateCommand: null,
    ...config,
  };

  return {
    id: "service-systemd",
    serverId: "server-1",
    type: "systemd",
    name: merged.unit,
    identifier: merged.unit,
    path: merged.repoPath,
    config: merged,
    state: "enabled",
    status: "unknown",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    lastCheckedAt: null,
    lastAppliedAt: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  } as Service;
}

const SHOW = /systemctl show .*--property=ActiveState,SubState,ExecMainStartTimestamp/;
const FETCH = /git -C .* fetch --prune/;
const REV_LIST = /git -C .* rev-list --left-right --count/;
const SHORT_HEAD = /git -C .* rev-parse --short HEAD$/;
const SHORT_UPSTREAM = /git -C .* rev-parse --short @\{u\}$/;

const SHOW_ACTIVE = [
  "ActiveState=active",
  "SubState=running",
  "ExecMainStartTimestamp=Mon 2026-11-28 10:00:00 UTC",
].join("\n");

function gitCommands(behind: number): FakeCommandSpec[] {
  return [
    [FETCH, { code: 0 }],
    [/git -C .* status --porcelain=v1$/, { stdout: "" }],
    [REV_LIST, { stdout: `0\t${behind}\n` }],
    [/git -C .* log --max-count=50/, { stdout: "" }],
    [SHORT_HEAD, { stdout: "abc123\n" }],
    [SHORT_UPSTREAM, { stdout: "def456\n" }],
  ];
}

describe("systemd check strategy", () => {
  it("reads the unit state with the exact quoted show command", async () => {
    const service = systemdService();
    const ctx = fakeCtx({ commands: [[SHOW, { stdout: SHOW_ACTIVE }]] });

    const result = await strategyFor(service).check(ctx, service);

    expect(ctx.commands).toEqual([
      "systemctl show --no-pager --property=ActiveState,SubState,ExecMainStartTimestamp 'api.service'",
    ]);
    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({
      unit: "api.service",
      activeState: "active",
      subState: "running",
      execMainStartTimestamp: "Mon 2026-11-28 10:00:00 UTC",
      mode: "monitoring",
    });
  });

  it("quotes unit names with shell metacharacters", async () => {
    const unit = "evil; rm -rf /";
    const service = systemdService({ unit });
    const ctx = fakeCtx({ commands: [[SHOW, { stdout: SHOW_ACTIVE }]] });

    await strategyFor(service).check(ctx, service);

    expect(ctx.commands).toEqual([
      `systemctl show --no-pager --property=ActiveState,SubState,ExecMainStartTimestamp ${shellQuote(unit)}`,
    ]);
  });

  it("returns unknown for an inactive monitoring-only unit", async () => {
    const service = systemdService();
    const ctx = fakeCtx({
      commands: [[SHOW, { stdout: "ActiveState=inactive\nSubState=dead\n" }]],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
  });

  it("returns unknown for updateCommand services without a repository", async () => {
    const service = systemdService({
      updateCommand: "docker compose pull && docker compose up -d",
    });
    const ctx = fakeCtx({ commands: [[SHOW, { stdout: SHOW_ACTIVE }]] });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({
      mode: "update_command",
      updateCommand: "docker compose pull && docker compose up -d",
      activeState: "active",
    });
    expect(ctx.commands).toEqual([
      "systemctl show --no-pager --property=ActiveState,SubState,ExecMainStartTimestamp 'api.service'",
    ]);
    expect(result.errorMessage).toMatch(/not executed during check/i);
  });

  it("uses git-behind when the unit has a repository", async () => {
    const service = systemdService({ repoPath: "/srv/repo" });
    const ctx = fakeCtx({ commands: [[SHOW, { stdout: SHOW_ACTIVE }], ...gitCommands(3)] });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("update_available");
    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBe("abc123");
    expect(result.availableVersion).toBe("def456");
    expect(result.details).toMatchObject({
      mode: "git",
      repoPath: "/srv/repo",
      activeState: "active",
      behind: 3,
      ahead: 0,
      dirty: false,
    });
    expect(ctx.commands).toContain("git -C '/srv/repo' fetch --prune");
  });

  it("reports unknown when the repository has no upstream, keeping unit details", async () => {
    const service = systemdService({ repoPath: "/srv/repo" });
    const ctx = fakeCtx({
      commands: [
        [SHOW, { stdout: SHOW_ACTIVE }],
        [FETCH, { code: 0 }],
        [/git -C .* status --porcelain=v1$/, { stdout: "" }],
        [REV_LIST, { code: 128, stderr: "fatal: no upstream configured" }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({
      unit: "api.service",
      activeState: "active",
      mode: "git",
    });
  });

  it("returns an explicit error when systemctl show fails", async () => {
    const service = systemdService();
    const ctx = fakeCtx({
      commands: [[SHOW, { code: 1, stderr: "Unit api.service could not be found." }]],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("error");
    expect(result.updateAvailable).toBe(false);
    expect(result.errorCode).toBe("COMMAND_FAILED");
    expect(result.errorMessage).toContain("could not be found");
  });

  it("returns the systemd strategy from strategyFor and rejects apply until Task 14", async () => {
    const service = systemdService();

    expect(strategyFor(service).type).toBe("systemd");
    await expect(
      strategyFor(service).apply(fakeCtx(), service, new FakeLogSink()),
    ).rejects.toMatchObject({ code: "APPLY_NOT_SUPPORTED" });
  });
});

describe("previewSystemd", () => {
  it("lists git, restart and status commands for a repository-backed unit", () => {
    const service = systemdService({ unit: "api.service", repoPath: "/srv/my app" });
    if (service.type !== "systemd") {
      throw new Error("expected a systemd service");
    }

    const preview = previewSystemd(service);

    expect(preview.map((item) => item.command)).toEqual([
      "git -C '/srv/my app' status --porcelain=v1",
      "git -C '/srv/my app' pull --ff-only",
      "sudo -n systemctl restart 'api.service'",
      "systemctl is-active 'api.service'",
      "systemctl status --no-pager -n 5 'api.service'",
    ]);
    expect(preview.every((item) => item.label.trim() !== "")).toBe(true);
  });

  it("omits sudo when previewing as root", () => {
    const service = systemdService({ unit: "api.service", repoPath: "/srv/repo" });
    if (service.type !== "systemd") {
      throw new Error("expected a systemd service");
    }

    const commands = previewSystemd(service, { isRoot: true }).map((item) => item.command);

    expect(commands).toContain("systemctl restart 'api.service'");
    expect(commands.join("\n")).not.toContain("sudo -n");
  });

  it("uses updateCommand when there is no repository", () => {
    const service = systemdService({
      unit: "worker.service",
      updateCommand: "  /opt/app/update.sh  ",
    });
    if (service.type !== "systemd") {
      throw new Error("expected a systemd service");
    }

    expect(previewSystemd(service).map((item) => item.command)).toEqual([
      "/opt/app/update.sh",
      "sudo -n systemctl restart 'worker.service'",
      "systemctl is-active 'worker.service'",
      "systemctl status --no-pager -n 5 'worker.service'",
    ]);
  });

  it("rejects a monitoring-only unit that cannot be applied", () => {
    const service = systemdService();
    if (service.type !== "systemd") {
      throw new Error("expected a systemd service");
    }

    expect(() => previewSystemd(service)).toThrow(UpdaterError);
    try {
      previewSystemd(service);
    } catch (error) {
      expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    }
  });
});

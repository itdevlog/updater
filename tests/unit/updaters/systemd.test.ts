import { describe, expect, it } from "vitest";
import { privilegedCommand } from "@/lib/domain/command";
import { previewFromPlan } from "@/lib/domain/command-plan";
import type { SystemdConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import { previewSystemd, strategyFor } from "@/lib/updaters";
import { fakeCtx } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function systemdService(overrides: Partial<SystemdConfig> = {}): ServiceOfType<"systemd"> {
  const config: SystemdConfig = {
    unit: "api.service",
    repoPath: null,
    updateCommand: "/opt/api/update.sh",
    ...overrides,
  };

  return {
    id: "svc_systemd",
    serverId: "srv_1",
    type: "systemd",
    name: config.unit,
    identifier: config.unit,
    path: config.repoPath,
    config,
    state: "enabled",
    previousState: null,
    status: "unknown",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    lastCheckedAt: null,
    lastAppliedAt: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

const SHOW_OUTPUT = [
  "ActiveState=active",
  "SubState=running",
  "ExecMainStartTimestamp=Mon 2026-01-01 00:00:00 UTC",
  "",
].join("\n");

function systemdCtx(options: { show?: string; showCode?: number } = {}) {
  return fakeCtx({
    commands: [
      [
        /systemctl show 'api\.service' --property=/,
        {
          code: options.showCode ?? 0,
          stdout: options.show ?? SHOW_OUTPUT,
          stderr: options.showCode === undefined ? "" : "unit not found",
        },
      ],
    ],
  });
}

describe("systemd check", () => {
  it("reads the unit state and reports ok for a monitoring-only active unit", async () => {
    const service = systemdService({ updateCommand: null });
    const ctx = systemdCtx();

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("ok");
    expect(result.updateAvailable).toBe(false);
    expect(result.currentVersion).toBe("Mon 2026-01-01 00:00:00 UTC");
    expect(result.details).toMatchObject({
      unit: "api.service",
      activeState: "active",
      subState: "running",
      updateCommandPresent: false,
    });
    expect(ctx.commands).toEqual([
      "LC_ALL=C systemctl show 'api.service' --property=ActiveState,SubState,ExecMainStartTimestamp",
    ]);
  });

  it("keeps a unit with updateCommand unknown and never runs the update command during check", async () => {
    const service = systemdService();
    const ctx = systemdCtx();

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ updateCommandPresent: true, activeState: "active" });
    expect(ctx.commands.some((command) => command.includes("/opt/api/update.sh"))).toBe(false);
  });

  it("returns unknown when systemd cannot inspect the unit", async () => {
    const service = systemdService();
    const ctx = systemdCtx({ showCode: 1 });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.errorCode).toBe("COMMAND_FAILED");
    expect(result.details).toMatchObject({ activeState: null, subState: null });
  });

  it("uses the linked git state when a repository is configured", async () => {
    const service = systemdService({ repoPath: "/srv/repo" });
    const ctx = fakeCtx({
      commands: [
        [/systemctl show 'api\.service' --property=/, { stdout: SHOW_OUTPUT }],
        [/git -C '\/srv\/repo' fetch --prune/, { code: 0 }],
        [/git -C '\/srv\/repo' status --porcelain/, { stdout: "## main...origin/main\n" }],
        [/git -C '\/srv\/repo' rev-list/, { stdout: "0\t3\n" }],
        [/git -C '\/srv\/repo' rev-parse --short HEAD/, { stdout: "abc123\n" }],
        [/git -C '\/srv\/repo' rev-parse --short @\{u\}/, { stdout: "def456\n" }],
        [/git -C '\/srv\/repo' log /, { stdout: "" }],
      ],
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("update_available");
    expect(result.updateAvailable).toBe(true);
    expect(result.details).toMatchObject({
      unit: "api.service",
      repoPath: "/srv/repo",
      git: { behind: 3, dirty: false },
    });
  });
});

describe("systemd plan and apply", () => {
  it("builds one restart with sudo -n and both active/status postchecks for non-root", () => {
    const service = systemdService();

    const plan = previewSystemd(service);
    const strategy = strategyFor(service);

    expect(strategy.buildPlan(service)).toEqual(plan);
    expect(strategy.preview(service)).toEqual(previewFromPlan(plan));
    expect(plan.steps).toEqual([
      {
        phase: "mutate",
        command: privilegedCommand("/opt/api/update.sh"),
        mutating: true,
        stopOnFailure: true,
        labelKey: "updates.systemd.update",
      },
      {
        phase: "mutate",
        command: privilegedCommand("systemctl restart 'api.service'"),
        mutating: true,
        stopOnFailure: true,
        labelKey: "updates.systemd.restart",
      },
      {
        phase: "postcheck",
        command: "systemctl is-active 'api.service'",
        mutating: false,
        stopOnFailure: false,
        labelKey: "updates.systemd.active",
      },
      {
        phase: "postcheck",
        command: "systemctl status --no-pager -n 5 'api.service'",
        mutating: false,
        stopOnFailure: false,
        labelKey: "updates.systemd.status",
      },
    ]);
  });

  it("keeps exactly one restart with an explicit root/non-root branch", () => {
    const service = systemdService();

    const plan = previewSystemd(service, { isRoot: true });
    const basePlan = previewSystemd(service, { isRoot: false });

    expect(plan).toEqual(basePlan);
    const restarts = plan.steps.filter((step) => step.command.includes("systemctl restart"));
    expect(restarts).toHaveLength(1);
    expect(restarts[0]?.command).toBe(privilegedCommand("systemctl restart 'api.service'"));
  });

  it.each([
    { label: "non-root", isRoot: false },
    { label: "root", isRoot: true },
  ])("executes exactly the plan for $label and restarts once", async ({ isRoot }) => {
    const service = systemdService();
    const plan = previewSystemd(service, { isRoot });
    const restart = privilegedCommand("systemctl restart 'api.service'");
    const ctx = fakeCtx({ isRoot });
    const log = new FakeLogSink();

    const result = await strategyFor(service).apply(ctx, service, log, plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
    expect(log.commands).toEqual(plan.steps.map((step) => step.command));
    expect(ctx.commands.filter((command) => command.includes("systemctl restart"))).toEqual([
      restart,
    ]);
    expect(ctx.commands.filter((command) => command.includes("is-active"))).toHaveLength(1);
    expect(
      ctx.commands.filter((command) => command.includes("status --no-pager -n 5")),
    ).toHaveLength(1);
  });

  it("keeps apply successful with warnings when best-effort postchecks fail", async () => {
    const service = systemdService();
    const plan = previewSystemd(service);
    const ctx = fakeCtx({
      commands: [
        [/systemctl is-active 'api\.service'/, { code: 3, stdout: "inactive\n" }],
        [
          /systemctl status --no-pager -n 5 'api\.service'/,
          () => {
            throw new Error("postcheck transport failed");
          },
        ],
      ],
    });
    const log = new FakeLogSink();

    const result = await strategyFor(service).apply(ctx, service, log, plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(log.infoMessages.filter((message) => message.includes("Best-effort"))).toHaveLength(2);
  });

  it("requires updateCommand for apply and executes nothing without it", async () => {
    const service = systemdService({ updateCommand: null });
    const plan = previewSystemd(service);
    const ctx = fakeCtx({});

    await expect(
      strategyFor(service).apply(ctx, service, new FakeLogSink(), plan),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(ctx.commands).toEqual([]);
  });

  it("delegates a repository-linked unit to the git plan and restart", async () => {
    const service = systemdService({ repoPath: "/srv/repo", updateCommand: null });
    const plan = previewSystemd(service);
    const ctx = fakeCtx({
      commands: [
        [/status --porcelain=v1/, { code: 0 }],
        [/pull --ff-only/, { code: 0 }],
        [/systemctl restart/, { code: 0 }],
        [/systemctl is-active/, { stdout: "active\n" }],
      ],
    });

    expect(plan.steps.some((step) => step.command.includes("pull --ff-only"))).toBe(true);
    expect(plan.steps.filter((step) => step.command.includes("systemctl restart"))).toHaveLength(1);

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
  });
});

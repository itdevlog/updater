import { describe, expect, it } from "vitest";

import type { ComposeConfig, GitConfig, SystemdConfig } from "@/lib/domain/service-config";
import type { Service } from "@/lib/domain/service";
import { previewCompose } from "@/lib/updaters/compose";
import { previewGit } from "@/lib/updaters/git";
import { previewSystemd } from "@/lib/updaters/systemd";
import { strategyFor } from "@/lib/updaters";

import { fakeCtx, type FakeCommandSpec } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function baseService(type: Service["type"]): Omit<Service, "type" | "config"> {
  return {
    id: `service-${type}`,
    serverId: "server-1",
    name: "service",
    identifier: "service",
    path: null,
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
  } as Omit<Service, "type" | "config">;
}

function composeService(config: Partial<ComposeConfig> = {}): Service {
  const merged: ComposeConfig = {
    projectName: "demo",
    workdir: "/srv/a b",
    configFiles: ["/srv/a b/compose.yml"],
    buildServices: [],
    ...config,
  };

  return {
    ...baseService("compose"),
    type: "compose",
    config: merged,
  } as Service;
}

function gitService(config: Partial<GitConfig> = {}): Service {
  const merged: GitConfig = {
    repoPath: "/srv/repo",
    branch: "main",
    remote: null,
    buildCommand: null,
    restartCommand: "sudo -n systemctl restart api",
    restartKind: "systemd",
    systemdUnit: "api.service",
    composeProject: null,
    ...config,
  };

  return {
    ...baseService("git"),
    type: "git",
    config: merged,
  } as Service;
}

function systemdService(config: Partial<SystemdConfig> = {}): Service {
  const merged: SystemdConfig = {
    unit: "api.service",
    repoPath: null,
    updateCommand: null,
    ...config,
  };

  return {
    ...baseService("systemd"),
    type: "systemd",
    config: merged,
  } as Service;
}

const GIT_STATUS = /git -C .* status --porcelain=v1$/;
const GIT_PULL = /git -C .* pull --ff-only$/;
const GIT_REV_PARSE = /git -C .* rev-parse --is-inside-work-tree/;
const COMPOSE_PULL = /docker compose .* pull$/;
const COMPOSE_BUILD = /docker compose .* build$/;
const COMPOSE_UP = /docker compose .* up -d$/;
const COMPOSE_PS = /docker compose .* ps --format json$/;
const SYSTEMD_RESTART = /systemctl restart/;
const SYSTEMD_ACTIVE = /systemctl is-active/;
const SYSTEMD_STATUS = /systemctl status --no-pager -n 5/;

function composeCommands(): FakeCommandSpec[] {
  return [
    [GIT_REV_PARSE, { stdout: "true\n" }],
    [GIT_STATUS, { stdout: "" }],
    [GIT_PULL, { code: 0 }],
    [COMPOSE_PULL, { code: 0 }],
    [COMPOSE_BUILD, { code: 0 }],
    [COMPOSE_UP, { code: 0 }],
    [COMPOSE_PS, { code: 0 }],
  ];
}

function gitCommands(): FakeCommandSpec[] {
  return [
    [GIT_STATUS, { stdout: "" }],
    [GIT_PULL, { code: 0 }],
    [SYSTEMD_RESTART, { code: 0 }],
    [SYSTEMD_ACTIVE, { code: 0, stdout: "active\n" }],
  ];
}

describe("applyCompose", () => {
  it("runs git, pull, build and up in order (brief example)", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({ commands: composeCommands() });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
    expect(ctx.commands.join("\n")).toMatch(/pull[\s\S]*build[\s\S]*up -d/);
    expect(ctx.commands).toEqual([
      "git -C '/srv/a b' rev-parse --is-inside-work-tree",
      "git -C '/srv/a b' status --porcelain=v1",
      "git -C '/srv/a b' pull --ff-only",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' pull",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' build",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' up -d",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' ps --format json",
    ]);
  });

  it("skips the git steps and proceeds to pull/build/up when the workdir is not a git repository", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [GIT_REV_PARSE, { code: 128, stderr: "fatal: not a git repository" }],
        [COMPOSE_PULL, { code: 0 }],
        [COMPOSE_BUILD, { code: 0 }],
        [COMPOSE_UP, { code: 0 }],
        [COMPOSE_PS, { code: 0 }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
    expect(ctx.commands.some((command) => command.includes("git pull"))).toBe(false);
    expect(ctx.commands.some((command) => command.includes("git -C") && command.includes("status"))).toBe(
      false,
    );
    expect(ctx.commands).toEqual([
      "git -C '/srv/a b' rev-parse --is-inside-work-tree",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' pull",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' build",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' up -d",
      "docker compose -p 'demo' -f '/srv/a b/compose.yml' --project-directory '/srv/a b' ps --format json",
    ]);
  });

  it("stops before any pull when the build worktree is dirty", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [GIT_REV_PARSE, { stdout: "true\n" }],
        [GIT_STATUS, { stdout: " M compose.yml\n" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "GIT_DIRTY" });
    expect(ctx.commands).toEqual([
      "git -C '/srv/a b' rev-parse --is-inside-work-tree",
      "git -C '/srv/a b' status --porcelain=v1",
    ]);
  });

  it("maps a diverged fast-forward pull to GIT_DIVERGED", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [GIT_REV_PARSE, { stdout: "true\n" }],
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 1, stderr: "fatal: Not possible to fast-forward, aborting." }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "GIT_DIVERGED" });
    expect(ctx.commands.some((command) => command.includes("docker compose"))).toBe(false);
  });

  it("maps other pull failures to GIT_PULL_FAILED", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [GIT_REV_PARSE, { stdout: "true\n" }],
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 1, stderr: "fatal: couldn't find remote ref main" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "GIT_PULL_FAILED" });
  });

  it("does not build or start containers when the image pull fails", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [[COMPOSE_PULL, { code: 1, stderr: "manifest unknown" }]],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "COMPOSE_PULL_FAILED" });
    expect(ctx.commands.some((command) => command.includes(" up -d"))).toBe(false);
  });

  it("does not start containers when the build fails", async () => {
    const service = composeService({ buildServices: ["web"] });
    const ctx = fakeCtx({
      commands: [
        [GIT_REV_PARSE, { stdout: "true\n" }],
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 0 }],
        [COMPOSE_PULL, { code: 0 }],
        [COMPOSE_BUILD, { code: 1, stderr: "compiler error" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "BUILD_FAILED" });
    expect(ctx.commands.some((command) => command.includes(" up -d"))).toBe(false);
  });

  it("maps a failed up to COMPOSE_UP_FAILED", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [
        [COMPOSE_PULL, { code: 0 }],
        [COMPOSE_UP, { code: 1, stderr: "port is already allocated" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "COMPOSE_UP_FAILED" });
  });

  it("treats the final ps probe as best-effort", async () => {
    const service = composeService();
    const ctx = fakeCtx({
      commands: [
        [COMPOSE_PULL, { code: 0 }],
        [COMPOSE_UP, { code: 0 }],
        [COMPOSE_PS, { code: 1, stderr: "format unsupported" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
  });

  it("previews exactly the commands apply executes (after the runtime git probe)", async () => {
    const service = composeService({ buildServices: ["web"] });
    if (service.type !== "compose") {
      throw new Error("expected compose service");
    }
    const ctx = fakeCtx({ commands: composeCommands() });

    await strategyFor(service).apply(ctx, service, new FakeLogSink());

    // The first command is the synchronous-preview-invisible git probe; the
    // rest must match the preview exactly.
    expect(ctx.commands[0]).toBe("git -C '/srv/a b' rev-parse --is-inside-work-tree");
    expect(ctx.commands.slice(1)).toEqual(previewCompose(service).map((item) => item.command));
  });
});

describe("applyGit", () => {
  it("runs dirty check, pull, build, restart and status in order", async () => {
    const service = gitService({ buildCommand: "npm ci && npm run build" });
    const ctx = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 0 }],
        [/cd .*npm ci && npm run build$/, { code: 0 }],
        [SYSTEMD_RESTART, { code: 0 }],
        [SYSTEMD_ACTIVE, { code: 0, stdout: "active\n" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
    expect(ctx.commands).toEqual([
      "git -C '/srv/repo' status --porcelain=v1",
      "git -C '/srv/repo' pull --ff-only",
      "cd '/srv/repo' && npm ci && npm run build",
      "sudo -n systemctl restart api",
      "systemctl is-active 'api.service'",
    ]);
  });

  it("rejects a dirty worktree before pulling (brief example)", async () => {
    const service = gitService();
    const ctx = fakeCtx({ commands: [[GIT_STATUS, { stdout: " M file\n" }]] });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "GIT_DIRTY" });
    expect(ctx.commands).toEqual(["git -C '/srv/repo' status --porcelain=v1"]);
  });

  it("validates restartCommand before any mutation", async () => {
    const service = gitService({ restartCommand: null });
    const ctx = fakeCtx();

    await expect(strategyFor(service).apply(ctx, service, new FakeLogSink())).rejects.toMatchObject(
      {
        code: "CONFIG_INVALID",
      },
    );
    expect(ctx.commands).toEqual([]);
  });

  it("maps pull divergence and other pull failures", async () => {
    const diverged = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 1, stderr: "fatal: Not possible to fast-forward" }],
      ],
    });
    const failed = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 1, stderr: "fatal: unable to access remote" }],
      ],
    });

    await expect(
      strategyFor(gitService()).apply(diverged, gitService(), new FakeLogSink()),
    ).resolves.toMatchObject({ success: false, errorCode: "GIT_DIVERGED" });
    await expect(
      strategyFor(gitService()).apply(failed, gitService(), new FakeLogSink()),
    ).resolves.toMatchObject({ success: false, errorCode: "GIT_PULL_FAILED" });
  });

  it("does not restart when the build fails", async () => {
    const service = gitService({ buildCommand: "make build" });
    const ctx = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 0 }],
        [/cd .*make build$/, { code: 1, stderr: "compile error" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "BUILD_FAILED" });
    expect(ctx.commands.some((command) => command.includes("systemctl"))).toBe(false);
  });

  it("maps a failed restart to RESTART_FAILED", async () => {
    const service = gitService();
    const ctx = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 0 }],
        [SYSTEMD_RESTART, { code: 1, stderr: "Job for api.service failed" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "RESTART_FAILED" });
    expect(ctx.commands.some((command) => command.includes("is-active"))).toBe(false);
  });

  it("keeps the update successful when the status probe fails", async () => {
    const service = gitService();
    const ctx = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 0 }],
        [SYSTEMD_RESTART, { code: 0 }],
        [SYSTEMD_ACTIVE, { code: 3, stderr: "inactive" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
  });

  it("previews exactly the commands apply executes", async () => {
    const service = gitService({ buildCommand: "make build" });
    if (service.type !== "git") {
      throw new Error("expected git service");
    }
    const ctx = fakeCtx({
      commands: [
        [GIT_STATUS, { stdout: "" }],
        [GIT_PULL, { code: 0 }],
        [/cd .*make build$/, { code: 0 }],
        [SYSTEMD_RESTART, { code: 0 }],
        [SYSTEMD_ACTIVE, { code: 0 }],
      ],
    });

    await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(previewGit(service).map((item) => item.command)).toEqual(ctx.commands);
  });
});

describe("applySystemd", () => {
  it("pulls a repository, restarts, and probes the unit", async () => {
    const service = systemdService({ repoPath: "/srv/repo" });
    const ctx = fakeCtx({ commands: gitCommands() });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
    expect(ctx.commands).toEqual([
      "git -C '/srv/repo' status --porcelain=v1",
      "git -C '/srv/repo' pull --ff-only",
      "sudo -n systemctl restart 'api.service'",
      "systemctl is-active 'api.service'",
      "systemctl status --no-pager -n 5 'api.service'",
    ]);
  });

  it("runs updateCommand when the unit has no repository", async () => {
    const service = systemdService({ updateCommand: "  /opt/app/update.sh  " });
    const ctx = fakeCtx({
      commands: [
        [/\/opt\/app\/update.sh$/, { code: 0 }],
        [SYSTEMD_RESTART, { code: 0 }],
        [SYSTEMD_ACTIVE, { code: 0 }],
        [SYSTEMD_STATUS, { code: 0 }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
    expect(ctx.commands).toEqual([
      "/opt/app/update.sh",
      "sudo -n systemctl restart 'api.service'",
      "systemctl is-active 'api.service'",
      "systemctl status --no-pager -n 5 'api.service'",
    ]);
  });

  it("rejects a monitoring-only unit before running any command", async () => {
    const service = systemdService();
    const ctx = fakeCtx();

    await expect(strategyFor(service).apply(ctx, service, new FakeLogSink())).rejects.toMatchObject(
      {
        code: "CONFIG_INVALID",
      },
    );
    expect(ctx.commands).toEqual([]);
  });

  it("does not restart when updateCommand fails", async () => {
    const service = systemdService({ updateCommand: "/opt/app/update.sh" });
    const ctx = fakeCtx({
      commands: [[/\/opt\/app\/update.sh$/, { code: 1, stderr: "download failed" }]],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "COMMAND_FAILED" });
    expect(ctx.commands.some((command) => command.includes("restart"))).toBe(false);
  });

  it("maps a failed restart to SYSTEMD_RESTART_FAILED", async () => {
    const service = systemdService({ updateCommand: "/opt/app/update.sh" });
    const ctx = fakeCtx({
      commands: [
        [/\/opt\/app\/update.sh$/, { code: 0 }],
        [SYSTEMD_RESTART, { code: 1, stderr: "unit failed" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result).toMatchObject({ success: false, errorCode: "SYSTEMD_RESTART_FAILED" });
  });

  it("omits sudo when applying as root", async () => {
    const service = systemdService({ updateCommand: "/opt/app/update.sh" });
    const ctx = fakeCtx({
      isRoot: true,
      commands: [
        [/\/opt\/app\/update.sh$/, { code: 0 }],
        [SYSTEMD_RESTART, { code: 0 }],
        [SYSTEMD_ACTIVE, { code: 0 }],
        [SYSTEMD_STATUS, { code: 0 }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(result.success).toBe(true);
    expect(ctx.commands).toContain("systemctl restart 'api.service'");
    expect(ctx.commands.join("\n")).not.toContain("sudo -n");
  });

  it("previews exactly the commands apply executes", async () => {
    const service = systemdService({ repoPath: "/srv/repo" });
    if (service.type !== "systemd") {
      throw new Error("expected systemd service");
    }
    const ctx = fakeCtx({ commands: gitCommands() });

    await strategyFor(service).apply(ctx, service, new FakeLogSink());

    expect(previewSystemd(service).map((item) => item.command)).toEqual(ctx.commands);
  });
});

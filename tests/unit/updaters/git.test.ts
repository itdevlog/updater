import { describe, expect, it } from "vitest";
import { previewFromPlan } from "@/lib/domain/command-plan";
import type { ComposeConfig, GitConfig, SystemdConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import { previewGit, strategyFor } from "@/lib/updaters";
import { fakeCtx } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function gitService(overrides: Partial<GitConfig> = {}): ServiceOfType<"git"> {
  const config: GitConfig = {
    repoPath: "/srv/repo",
    branch: "main",
    remote: "origin",
    buildCommand: null,
    restartCommand: "sudo -n systemctl restart 'api.service'",
    restartKind: "systemd",
    systemdUnit: "api.service",
    composeProject: null,
    ...overrides,
  };

  return {
    id: "svc_git",
    serverId: "srv_1",
    type: "git",
    name: "repo",
    identifier: config.repoPath,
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

function composeService(config: ComposeConfig): ServiceOfType<"compose"> {
  return {
    id: "svc_compose",
    serverId: "srv_1",
    type: "compose",
    name: config.projectName,
    identifier: `compose:${config.projectName}`,
    path: config.workdir,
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

function systemdService(config: SystemdConfig): ServiceOfType<"systemd"> {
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

interface GitCtxOverrides {
  fetchCode?: number;
  status?: string;
  statusCode?: number;
  revList?: string;
  revListCode?: number;
  head?: string;
  headCode?: number;
  upstream?: string;
  upstreamCode?: number;
  log?: string;
  logCode?: number;
}

function gitCtx(overrides: GitCtxOverrides = {}) {
  return fakeCtx({
    commands: [
      [
        /git -C .* fetch --prune/,
        {
          code: overrides.fetchCode ?? 0,
          stderr: overrides.fetchCode === undefined ? "" : "fetch failed",
        },
      ],
      [
        /git -C .* status --porcelain/,
        {
          code: overrides.statusCode ?? 0,
          stdout: overrides.status ?? "## main...origin/main\n",
          stderr: overrides.statusCode === undefined ? "" : "status failed",
        },
      ],
      [
        /git -C .* rev-parse --short HEAD/,
        {
          code: overrides.headCode ?? 0,
          stdout: overrides.head ?? "abc123\n",
          stderr: overrides.headCode === undefined ? "" : "head failed",
        },
      ],
      [
        /git -C .* rev-list --left-right --count HEAD\.\.\.@\{u\}/,
        {
          code: overrides.revListCode ?? 0,
          stdout: overrides.revList ?? "0\t0\n",
          stderr: overrides.revListCode === undefined ? "" : "no upstream",
        },
      ],
      [
        /git -C .* rev-parse --short @\{u\}/,
        {
          code: overrides.upstreamCode ?? 0,
          stdout: overrides.upstream ?? "def456\n",
          stderr: overrides.upstreamCode === undefined ? "" : "no upstream",
        },
      ],
      [
        /git -C .* log .*--max-count=50 .*HEAD\.\.@\{u\}/,
        {
          code: overrides.logCode ?? 0,
          stdout: overrides.log ?? "",
          stderr: overrides.logCode === undefined ? "" : "log failed",
        },
      ],
    ],
  });
}

const MANY_COMMITS = Array.from({ length: 60 }, (_, index) => {
  return `${(index + 1).toString(16)}\tcommit ${index + 1}\t2026-01-01T00:00:00Z`;
}).join("\n");

describe("git check", () => {
  it("reports dirty and behind state with short versions and a capped commit log", async () => {
    const service = gitService({ restartCommand: "sudo -n systemctl restart api" });
    const ctx = gitCtx({
      status: "## main...origin/main\n M src/app.ts\n",
      revList: "0\t2\n",
      head: "abc123\n",
      upstream: "def456\n",
      log: MANY_COMMITS,
    });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.details.dirty).toBe(true);
    expect(result.updateAvailable).toBe(true);
    expect(result.status).toBe("update_available");
    expect(result.currentVersion).toBe("abc123");
    expect(result.availableVersion).toBe("def456");
    expect(result.details).toMatchObject({ ahead: 0, behind: 2, dirty: true });
    expect(result.details.commits).toHaveLength(50);

    const logCommand = ctx.commands.find((command) => command.includes(" log "));
    expect(logCommand).toContain("--max-count=50");
    expect(logCommand).toContain("HEAD..@{u}");
  });

  it("reports ok when the repository is clean and level with its upstream", async () => {
    const service = gitService();
    const ctx = gitCtx({ status: "## main...origin/main\n" });

    const result = await strategyFor(service).check(ctx, service);

    expect(result).toMatchObject({
      status: "ok",
      updateAvailable: false,
      currentVersion: "abc123",
      availableVersion: "def456",
    });
    expect(result.details).toMatchObject({ ahead: 0, behind: 0, dirty: false, commits: [] });
  });

  it.each([
    { label: "only local commits", revList: "2\t0\n", expectedStatus: "ok" },
    { label: "diverged branches", revList: "2\t1\n", expectedStatus: "update_available" },
  ])("reports $label from ahead/behind counts", async ({ revList, expectedStatus }) => {
    const service = gitService();
    const ctx = gitCtx({ revList });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe(expectedStatus);
    expect(result.details).toMatchObject({
      ahead: 2,
      behind: expectedStatus === "update_available" ? 1 : 0,
    });
    expect(result.updateAvailable).toBe(expectedStatus === "update_available");
  });

  it.each([
    { label: "missing upstream", status: "## main\n" },
    { label: "detached HEAD", status: "## HEAD (no branch)\n" },
  ])("returns unknown for $label", async ({ status }) => {
    const service = gitService();
    const ctx = gitCtx({ status, revListCode: 128, upstreamCode: 128 });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.availableVersion).toBeNull();
    expect(result.details).toMatchObject({ ahead: null, behind: null, dirty: false });
    expect(result.errorCode).toBe("COMMAND_FAILED");
  });

  it("returns unknown rather than ok when fetch fails", async () => {
    const service = gitService();
    const ctx = gitCtx({ fetchCode: 1, revList: "0\t2\n" });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ behind: 2 });
    expect(result.errorCode).toBe("COMMAND_FAILED");
  });

  it("returns unknown when git status cannot be read", async () => {
    const service = gitService();
    const ctx = gitCtx({ statusCode: 128 });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.details).toMatchObject({ dirty: null, ahead: null, behind: null });
    expect(result.errorCode).toBe("COMMAND_FAILED");
  });

  it.each([
    { label: "garbage", revList: "fatal: bad revision 'HEAD...@{u}'\n" },
    { label: "empty", revList: "" },
    { label: "one field", revList: "0\n" },
    { label: "three fields", revList: "0 0 1\n" },
  ])("returns unknown for $label rev-list output with exit code 0", async ({ revList }) => {
    const service = gitService();
    const ctx = gitCtx({ revList });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ ahead: null, behind: null });
    expect(result.errorCode).toBe("COMMAND_FAILED");
  });

  it("returns unknown for empty status and empty upstream without falling back to config.branch", async () => {
    const service = gitService();
    const ctx = gitCtx({ status: "", upstream: "", revList: "0\t0\n" });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ branch: null, ahead: null, behind: null });
    expect(result.errorCode).toBe("COMMAND_FAILED");
  });

  it("returns unknown for status output without a branch header", async () => {
    const service = gitService();
    const ctx = gitCtx({ status: " M src/app.ts\n", revList: "0\t0\n" });

    const result = await strategyFor(service).check(ctx, service);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ branch: null, ahead: null, behind: null });
    expect(result.errorCode).toBe("COMMAND_FAILED");
  });

  it("quotes the repository path in every git command", async () => {
    const service = gitService({ repoPath: "/srv/a b" });
    const ctx = gitCtx({});

    await strategyFor(service).check(ctx, service);

    for (const command of ctx.commands) {
      expect(command).toContain("git -C '/srv/a b'");
    }
  });
});

describe("git plan and apply", () => {
  it("builds a deterministic quoted plan with one restart and a systemd postcheck", () => {
    const service = gitService({
      repoPath: "/srv/a b",
      buildCommand: "npm ci && npm run build",
      restartCommand: "sudo -n systemctl restart 'api.service'",
      restartKind: "systemd",
      systemdUnit: "api.service",
    });

    const plan = previewGit(service);
    const strategy = strategyFor(service);

    expect(strategy.buildPlan(service)).toEqual(plan);
    expect(strategy.preview(service)).toEqual(previewFromPlan(plan));
    expect(plan.version).toBe(1);

    expect(plan.steps).toContainEqual({
      phase: "preflight",
      command: `out=$(git -C '/srv/a b' status --porcelain=v1) || exit 2; [ -z "$out" ] || exit 1`,
      mutating: false,
      stopOnFailure: true,
      labelKey: "updates.git.checkDirty",
    });
    expect(plan.steps).toContainEqual({
      phase: "mutate",
      command: "git -C '/srv/a b' pull --ff-only",
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.pull",
    });
    expect(plan.steps).toContainEqual({
      phase: "mutate",
      command: "cd '/srv/a b' && bash -lc 'npm ci && npm run build'",
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.build",
    });
    expect(plan.steps).toContainEqual({
      phase: "mutate",
      command: "sudo -n systemctl restart 'api.service'",
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.restart",
    });
    expect(plan.steps).toContainEqual({
      phase: "postcheck",
      command: "systemctl is-active 'api.service'",
      mutating: false,
      stopOnFailure: false,
      labelKey: "updates.systemd.active",
    });

    const restarts = plan.steps.filter((step) => step.command.includes("systemctl restart"));
    expect(restarts).toHaveLength(1);
  });

  it("executes exactly the supplied plan and returns a confirmed result", async () => {
    const service = gitService({
      buildCommand: "npm run build",
      restartCommand: "sudo -n systemctl restart 'api.service'",
    });
    const plan = strategyFor(service).buildPlan(service);
    const ctx = fakeCtx({});
    const log = new FakeLogSink();

    const result = await strategyFor(service).apply(ctx, service, log, plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
    expect(log.commands).toEqual(plan.steps.map((step) => step.command));
  });

  it("fails a dirty preflight with GIT_DIRTY and never executes a mutating command", async () => {
    const service = gitService({
      buildCommand: "npm run build",
      restartCommand: "sudo -n systemctl restart 'api.service'",
    });
    const plan = strategyFor(service).buildPlan(service);
    const ctx = fakeCtx({
      commands: [[/status --porcelain=v1/, { code: 1 }]],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "GIT_DIRTY",
      phase: "preflight",
      remoteChange: "none",
    });
    expect(ctx.commands).toEqual([plan.steps[0]?.command]);
    expect(ctx.commands.some((command) => command.includes(" pull "))).toBe(false);
    expect(ctx.commands.some((command) => command.includes("systemctl restart"))).toBe(false);
  });

  it("distinguishes a failed status command from a dirty tree in preflight", async () => {
    const service = gitService();
    const plan = strategyFor(service).buildPlan(service);
    const ctx = fakeCtx({
      commands: [[/status --porcelain=v1/, { code: 2, stderr: "git status failed" }]],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "COMMAND_FAILED",
      phase: "preflight",
      remoteChange: "none",
    });
    expect(ctx.commands).toEqual([plan.steps[0]?.command]);
  });

  it("reports possible remote change when the first mutating step fails", async () => {
    const service = gitService({
      restartCommand: "sudo -n systemctl restart 'api.service'",
    });
    const plan = strategyFor(service).buildPlan(service);
    const ctx = fakeCtx({
      commands: [[/ pull --ff-only/, { code: 1, stderr: "pull failed" }]],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "GIT_PULL_FAILED",
      phase: "mutate",
      remoteChange: "possible",
    });
    expect(ctx.commands).toHaveLength(2);
  });

  it("reports confirmed remote change when build fails after a successful pull", async () => {
    const service = gitService({
      buildCommand: "npm run build",
      restartCommand: "sudo -n systemctl restart 'api.service'",
    });
    const plan = strategyFor(service).buildPlan(service);
    const ctx = fakeCtx({
      commands: [
        [/ pull --ff-only/, { code: 0 }],
        [/bash -lc 'npm run build'/, { code: 1, stderr: "build failed" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "BUILD_FAILED",
      phase: "mutate",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toHaveLength(3);
    expect(ctx.commands.some((command) => command.includes("systemctl restart"))).toBe(false);
  });

  it("rejects apply without a restart command before executing anything", async () => {
    const service = gitService({
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
    });
    const ctx = fakeCtx({});

    await expect(
      strategyFor(service).apply(ctx, service, new FakeLogSink(), { version: 1, steps: [] }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(ctx.commands).toEqual([]);
  });
});

describe("plan/preview/apply equivalence", () => {
  const services = [
    {
      name: "compose",
      service: composeService({
        projectName: "demo",
        workdir: "/srv/demo",
        configFiles: ["/srv/demo/compose.yml"],
        buildServices: [],
      }),
      applySupported: true,
    },
    {
      name: "git",
      service: gitService({
        buildCommand: "npm run build",
        restartCommand: "sudo -n systemctl restart 'api.service'",
      }),
      applySupported: true,
    },
    {
      name: "systemd",
      service: systemdService({
        unit: "api.service",
        repoPath: null,
        updateCommand: "/opt/api/update.sh",
      }),
      applySupported: true,
    },
  ] as const;

  it.each(services)(
    "keeps $name preview and apply aligned with the immutable plan",
    async ({ service, applySupported }) => {
      const strategy = strategyFor(service);
      const plan = strategy.buildPlan(service);

      expect(strategy.buildPlan(service)).toEqual(plan);
      expect(strategy.preview(service)).toEqual(previewFromPlan(plan));

      const ctx = fakeCtx({});

      if (!applySupported) {
        await expect(strategy.apply(ctx, service, new FakeLogSink(), plan)).rejects.toMatchObject({
          code: "APPLY_NOT_SUPPORTED",
        });
        expect(ctx.commands).toEqual([]);
        return;
      }

      const result = await strategy.apply(ctx, service, new FakeLogSink(), plan);

      expect(result.success).toBe(true);
      expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
    },
  );
});

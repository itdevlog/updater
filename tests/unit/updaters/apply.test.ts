import { describe, expect, it } from "vitest";
import { privilegedCommand } from "@/lib/domain/command";
import { hashCommandPlan, type CommandPlan } from "@/lib/domain/command-plan";
import type { ComposeConfig, GitConfig, SystemdConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import type { ExecOptions, ExecResult, LogSink } from "@/lib/ssh/types";
import {
  buildServicePlanPreview,
  previewCompose,
  previewGit,
  previewSystemd,
  strategyFor,
} from "@/lib/updaters";
import {
  FakeExecutor,
  fakeCtx,
  type FakeCommandRule,
  type FakeExecContext,
  type FakeExecutorOptions,
} from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

function gitService(overrides: Partial<GitConfig> = {}): ServiceOfType<"git"> {
  const config: GitConfig = {
    repoPath: "/srv/repo",
    branch: "main",
    remote: "origin",
    buildCommand: "npm run build",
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

function composeService(overrides: Partial<ComposeConfig> = {}): ServiceOfType<"compose"> {
  const config: ComposeConfig = {
    projectName: "demo",
    workdir: "/srv/demo",
    configFiles: ["/srv/demo/compose.yml"],
    buildServices: ["api"],
    ...overrides,
  };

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

const GIT_COMMANDS: FakeCommandRule[] = [
  [/status --porcelain=v1/, { stdout: "" }],
  [/pull --ff-only/, { code: 0 }],
  [/bash -lc 'npm run build'/, { code: 0 }],
  [/systemctl restart/, { code: 0 }],
  [/systemctl is-active/, { stdout: "active\n" }],
];

const COMPOSE_COMMANDS: FakeCommandRule[] = [
  [/git -C .* status --porcelain/, { stdout: "" }],
  [/git -C .* pull --ff-only/, { code: 0 }],
  [/docker compose .* pull/, { code: 0 }],
  [/docker compose .* build/, { code: 0 }],
  [/docker compose .* up -d/, { code: 0 }],
  [/docker compose .* ps --format json/, { stdout: "[]\n" }],
];

/**
 * A transport that can lose the connection immediately after a command is
 * sent. `reexecCount` counts commands that were sent more than once, which is
 * exactly the automatic retry this task forbids.
 */
class DisconnectExecutor extends FakeExecutor {
  readonly streamed: string[] = [];

  constructor(
    private readonly disconnectAt: RegExp | null,
    options: FakeExecutorOptions = {},
  ) {
    super(options);
  }

  override async stream(command: string, sink: LogSink, opts?: ExecOptions): Promise<ExecResult> {
    this.streamed.push(command);
    sink.command(command);

    if (this.disconnectAt !== null && this.disconnectAt.test(command)) {
      this.commands.push(command);
      throw new Error("SSH connection closed after command was sent");
    }

    return super.stream(command, sink, opts);
  }

  get reexecCount(): number {
    return this.streamed.length - new Set(this.streamed).size;
  }
}

function disconnectCtx(
  disconnectAt: RegExp | null,
  commands: FakeCommandRule[],
): FakeExecContext & { reexecCount: number } {
  const executor = new DisconnectExecutor(disconnectAt, { commands });
  const log = new FakeLogSink();
  const ctx: FakeExecContext & { reexecCount: number } = {
    executor,
    commands: executor.commands,
    isRoot: false,
    arch: "amd64",
    log,
    timeoutMs: 60_000,
    signal: new AbortController().signal,
    get reexecCount() {
      return executor.reexecCount;
    },
  };

  return ctx;
}

function isMutating(plan: CommandPlan, command: string): boolean {
  return plan.steps.some((step) => step.command === command && step.mutating);
}

describe("compose apply", () => {
  it("runs the supplied plan in pull/build/up order and reports a confirmed change", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({ commands: COMPOSE_COMMANDS });
    const log = new FakeLogSink();

    const result = await strategyFor(service).apply(ctx, service, log, plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
    expect(ctx.commands.join("\n")).toMatch(/pull[\s\S]*build[\s\S]*up -d/);
  });

  it("fails a dirty preflight with GIT_DIRTY before any mutation", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({
      commands: [[/git -C .* status --porcelain/, { stdout: "## main...origin/main\n M file\n" }]],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "GIT_DIRTY",
      phase: "preflight",
      remoteChange: "none",
    });
    expect(ctx.commands).toEqual([plan.steps[0]?.command]);
    expect(ctx.commands.some((command) => command.includes("pull"))).toBe(false);
  });

  it("maps a failed preflight command to COMMAND_FAILED", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({ commands: [[/status --porcelain/, { code: 2 }]] });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "COMMAND_FAILED",
      phase: "preflight",
      remoteChange: "none",
    });
    expect(ctx.commands).toHaveLength(1);
  });

  it("does not build or start after a failed compose pull", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({
      commands: [
        [/git -C .* status --porcelain/, { stdout: "" }],
        [/git -C .* pull --ff-only/, { code: 0 }],
        [/docker compose .* pull/, { code: 1, stderr: "registry unavailable" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "COMPOSE_PULL_FAILED",
      phase: "mutate",
      remoteChange: "confirmed",
    });
    expect(ctx.commands.some((command) => command.includes(" build"))).toBe(false);
    expect(ctx.commands.some((command) => command.includes(" up -d"))).toBe(false);
  });

  it("does not start after a failed build and keeps the successful pull confirmed", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({
      commands: [
        [/git -C .* status --porcelain/, { stdout: "" }],
        [/git -C .* pull --ff-only/, { code: 0 }],
        [/docker compose .* pull/, { code: 0 }],
        [/docker compose .* build/, { code: 1, stderr: "build failed" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "BUILD_FAILED",
      phase: "mutate",
      remoteChange: "confirmed",
    });
    expect(ctx.commands.some((command) => command.includes(" up -d"))).toBe(false);
  });

  it("reports COMPOSE_UP_FAILED after a successful pull and build", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({
      commands: [
        [/git -C .* status --porcelain/, { stdout: "" }],
        [/git -C .* pull --ff-only/, { code: 0 }],
        [/docker compose .* pull/, { code: 0 }],
        [/docker compose .* build/, { code: 0 }],
        [/docker compose .* up -d/, { code: 1, stderr: "port busy" }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "COMPOSE_UP_FAILED",
      phase: "mutate",
      remoteChange: "confirmed",
    });
  });

  it("keeps the apply successful when the best-effort ps post-check fails", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({
      commands: [
        ...COMPOSE_COMMANDS.slice(0, 5),
        [/docker compose .* ps --format json/, { code: 1, stderr: "ps failed" }],
      ],
    });
    const log = new FakeLogSink();

    const result = await strategyFor(service).apply(ctx, service, log, plan);

    expect(result).toMatchObject({ success: true, phase: "complete", remoteChange: "confirmed" });
    expect(log.infoMessages.some((message) => message.includes("Best-effort"))).toBe(true);
  });

  it("distinguishes a diverged git pull from a generic pull failure", async () => {
    const service = composeService();
    const plan = previewCompose(service);
    const ctx = fakeCtx({
      commands: [
        [/git -C .* status --porcelain/, { stdout: "" }],
        [
          /git -C .* pull --ff-only/,
          { code: 128, stderr: "fatal: Not possible to fast-forward, aborting." },
        ],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "GIT_DIVERGED",
      phase: "mutate",
      remoteChange: "possible",
    });
  });

  it("executes only the steps of the supplied plan", async () => {
    const service = composeService();
    const custom: CommandPlan = {
      version: 1,
      steps: [
        {
          phase: "mutate",
          command: "docker compose -p 'demo' pull",
          mutating: true,
          stopOnFailure: true,
          labelKey: "updates.compose.pull",
        },
        {
          phase: "postcheck",
          command: "docker compose -p 'demo' ps --format json",
          mutating: false,
          stopOnFailure: false,
          labelKey: "updates.compose.status",
        },
      ],
    };
    const ctx = fakeCtx({ commands: COMPOSE_COMMANDS });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), custom);

    expect(result.success).toBe(true);
    expect(ctx.commands).toEqual(custom.steps.map((step) => step.command));
  });
});

describe("git preview", () => {
  it("returns an empty plan and a restart warning for a schema-valid restartless git service", () => {
    const service = gitService({ restartCommand: null, restartKind: null, systemdUnit: null });
    const emptyPlan: CommandPlan = { version: 1, steps: [] };

    const preview = buildServicePlanPreview(service);

    expect(preview.commandPlan).toEqual(emptyPlan);
    expect(preview.preview).toEqual([]);
    expect(preview.commandPlanHash).toBe(hashCommandPlan(emptyPlan));
    expect(preview.warnings.join(" ")).toMatch(/restart/i);
  });
});

describe("git apply", () => {
  it("fails a dirty preflight with GIT_DIRTY and no commands after it", async () => {
    const service = gitService();
    const plan = previewGit(service);
    const ctx = fakeCtx({ commands: [[/status --porcelain=v1/, { code: 1 }]] });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "GIT_DIRTY",
      phase: "preflight",
      remoteChange: "none",
    });
    expect(ctx.commands).toEqual([plan.steps[0]?.command]);
  });

  it("keeps a failed build after a successful pull as a confirmed failure", async () => {
    const service = gitService();
    const plan = previewGit(service);
    const ctx = fakeCtx({
      commands: [
        [/status --porcelain=v1/, { code: 0 }],
        [/pull --ff-only/, { code: 0 }],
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
    expect(ctx.commands.some((command) => command.includes("systemctl restart"))).toBe(false);
  });

  it("reports possible when the connection drops after pull was sent", async () => {
    const service = gitService({ buildCommand: null });
    const plan = previewGit(service);
    const ctx = disconnectCtx(/pull --ff-only/, [
      [/status --porcelain=v1/, { code: 0 }],
      [/pull --ff-only/, { code: 0 }],
    ]);

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "GIT_PULL_FAILED",
      phase: "mutate",
      remoteChange: "possible",
    });
    expect(ctx.commands.filter((command) => isMutating(plan, command))).toHaveLength(1);
    expect(ctx.reexecCount).toBe(0);
  });

  it.each([
    { phase: "preflight", pattern: /status --porcelain=v1/, remoteChange: "none" },
    { phase: "pull", pattern: /pull --ff-only/, remoteChange: "possible" },
    // A completed pull is already a confirmed remote change even when the
    // connection drops during a later build/restart.
    { phase: "build", pattern: /bash -lc 'npm run build'/, remoteChange: "confirmed" },
    { phase: "restart", pattern: /systemctl restart/, remoteChange: "confirmed" },
  ])(
    "keeps reexecCount at zero and reports $remoteChange when the connection drops at $phase",
    async ({ pattern, remoteChange }) => {
      const service = gitService();
      const plan = previewGit(service);
      const ctx = disconnectCtx(pattern, GIT_COMMANDS);

      const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

      expect(result.success).toBe(false);
      expect(result.remoteChange).toBe(remoteChange);
      expect(ctx.reexecCount).toBe(0);
    },
  );
});

describe("systemd apply", () => {
  it("delegates a repository-linked unit to the git plan and restart", async () => {
    const service = systemdService({ repoPath: "/srv/repo", updateCommand: null });
    const plan = previewSystemd(service);

    expect(plan.steps.some((step) => step.command.includes("pull --ff-only"))).toBe(true);
    expect(plan.steps.filter((step) => step.command.includes("systemctl restart"))).toHaveLength(1);

    const ctx = fakeCtx({ commands: GIT_COMMANDS });
    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({
      success: true,
      phase: "complete",
      remoteChange: "confirmed",
    });
    expect(ctx.commands).toEqual(plan.steps.map((step) => step.command));
  });

  it.each([
    { label: "non-root", isRoot: false },
    { label: "root", isRoot: true },
  ])("generates one restart for $label", ({ isRoot }) => {
    const service = systemdService({ repoPath: "/srv/repo", updateCommand: null });
    const plan = previewSystemd(service, { isRoot });

    expect(plan.steps.filter((step) => step.command.includes("systemctl restart"))).toEqual([
      expect.objectContaining({
        command: privilegedCommand("systemctl restart 'api.service'"),
      }),
    ]);
  });

  it("executes exactly one update command and one restart for a standalone unit", async () => {
    const service = systemdService();
    const plan = previewSystemd(service);
    const ctx = fakeCtx({
      commands: [
        [/\/opt\/api\/update\.sh/, { code: 0 }],
        [/systemctl restart/, { code: 0 }],
      ],
    });

    const result = await strategyFor(service).apply(ctx, service, new FakeLogSink(), plan);

    expect(result).toMatchObject({ success: true, remoteChange: "confirmed" });
    expect(ctx.commands.filter((command) => command.includes("/opt/api/update.sh"))).toHaveLength(
      1,
    );
    expect(ctx.commands.filter((command) => command.includes("systemctl restart"))).toHaveLength(1);
  });

  it("rejects an empty standalone configuration with CONFIG_INVALID and no commands", async () => {
    const service = systemdService({ repoPath: null, updateCommand: null });
    const plan: CommandPlan = { version: 1, steps: [] };
    const ctx = fakeCtx({});

    await expect(
      strategyFor(service).apply(ctx, service, new FakeLogSink(), plan),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(ctx.commands).toEqual([]);
  });
});

describe("container apply", () => {
  it("stays read-only and executes no commands", async () => {
    const service = {
      ...systemdService(),
      id: "svc_container",
      type: "container" as const,
      identifier: "web",
      config: { containerName: "web", image: "nginx:latest" },
    };
    const plan: CommandPlan = { version: 1, steps: [] };
    const ctx = fakeCtx({});

    await expect(
      strategyFor(service).apply(ctx, service, new FakeLogSink(), plan),
    ).rejects.toMatchObject({ code: "APPLY_NOT_SUPPORTED" });
    expect(ctx.commands).toEqual([]);
  });
});

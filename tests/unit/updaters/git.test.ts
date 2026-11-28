import { describe, expect, it } from "vitest";

import { shellQuote } from "@/lib/domain/command";
import type { GitConfig } from "@/lib/domain/service-config";
import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import { strategyFor } from "@/lib/updaters";
import { checkGit, previewGit } from "@/lib/updaters/git";

import { fakeCtx, type FakeCommandSpec } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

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
    id: "service-git",
    serverId: "server-1",
    type: "git",
    name: "repo",
    identifier: "/srv/repo",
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

const FETCH = /git -C .* fetch --prune/;
const STATUS = /git -C .* status --porcelain=v1$/;
const REV_LIST = /git -C .* rev-list --left-right --count/;
const LOG = /git -C .* log --max-count=50/;
const SHORT_HEAD = /git -C .* rev-parse --short HEAD$/;
const SHORT_UPSTREAM = /git -C .* rev-parse --short @\{u\}$/;

function currentCommands(): FakeCommandSpec[] {
  return [
    [FETCH, { code: 0 }],
    [STATUS, { stdout: "" }],
    [REV_LIST, { stdout: "0\t0\n" }],
    [LOG, { stdout: "" }],
    [SHORT_HEAD, { stdout: "abc123\n" }],
    [SHORT_UPSTREAM, { stdout: "abc123\n" }],
  ];
}

describe("git check strategy", () => {
  it("reports update_available and keeps dirty details (brief example)", async () => {
    const git = gitService({
      repoPath: "/srv/repo",
      restartCommand: "sudo -n systemctl restart api",
    });
    const ctx = fakeCtx({
      commands: [
        [FETCH, { code: 0 }],
        [STATUS, { stdout: " M src/app.ts\n" }],
        [REV_LIST, { stdout: "0\t2\n" }],
        [LOG, { stdout: "abc123\tFix the parser\nabc124\tAdd tests\n" }],
        [SHORT_HEAD, { stdout: "abc123\n" }],
        [SHORT_UPSTREAM, { stdout: "def456\n" }],
      ],
    });

    const result = await strategyFor(git).check(ctx, git);

    expect(result.status).toBe("update_available");
    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBe("abc123");
    expect(result.availableVersion).toBe("def456");
    expect(result.details).toMatchObject({
      dirty: true,
      ahead: 0,
      behind: 2,
      commits: [
        { hash: "abc123", subject: "Fix the parser" },
        { hash: "abc124", subject: "Add tests" },
      ],
    });
  });

  it("returns the GitCheck shape from checkGit", async () => {
    const ctx = fakeCtx({ commands: currentCommands() });

    const result = await checkGit(ctx, gitService().config as GitConfig);

    expect(result).toEqual({
      status: "ok",
      currentVersion: "abc123",
      availableVersion: "abc123",
      updateAvailable: false,
      ahead: 0,
      behind: 0,
      dirty: false,
      commits: [],
    });
  });

  it("runs the brief command set in order with a quoted repository path", async () => {
    const repoPath = "/srv/my app's/repo";
    const git = gitService({ repoPath });
    const ctx = fakeCtx({ commands: currentCommands() });

    await checkGit(ctx, git.config as GitConfig);

    const quoted = shellQuote(repoPath);
    expect(ctx.commands).toEqual([
      `git -C ${quoted} fetch --prune`,
      `git -C ${quoted} status --porcelain=v1`,
      `git -C ${quoted} rev-list --left-right --count HEAD...@{u}`,
      `git -C ${quoted} log --max-count=50 --format='%h%x09%s' HEAD..@{u}`,
      `git -C ${quoted} rev-parse --short HEAD`,
      `git -C ${quoted} rev-parse --short @{u}`,
    ]);
    expect(ctx.commands[0]).not.toContain("my app's/repo fetch");
  });

  it("returns unknown, never ok, when fetch fails", async () => {
    const git = gitService();
    const ctx = fakeCtx({
      commands: [[FETCH, { code: 128, stderr: "fatal: unable to access remote" }]],
    });

    const result = await strategyFor(git).check(ctx, git);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.errorCode).toBe("COMMAND_FAILED");
    expect(result.errorMessage).toContain("unable to access remote");
    expect(result.details).toMatchObject({ dirty: null, behind: null, commits: [] });
  });

  it("returns unknown when there is no upstream or HEAD is detached, keeping dirty state", async () => {
    const git = gitService();
    const ctx = fakeCtx({
      commands: [
        [FETCH, { code: 0 }],
        [STATUS, { stdout: " M src/app.ts\n" }],
        [REV_LIST, { code: 128, stderr: "fatal: no upstream configured for branch 'main'" }],
      ],
    });

    const result = await strategyFor(git).check(ctx, git);

    expect(result.status).toBe("unknown");
    expect(result.updateAvailable).toBe(false);
    expect(result.details).toMatchObject({ dirty: true, ahead: null, behind: null, commits: [] });
    expect(result.errorMessage).toMatch(/no upstream/i);
  });

  it("returns unknown when git status cannot be read", async () => {
    const git = gitService();
    const ctx = fakeCtx({
      commands: [
        [FETCH, { code: 0 }],
        [STATUS, { code: 128, stderr: "fatal: not a git repository" }],
      ],
    });

    const result = await strategyFor(git).check(ctx, git);

    expect(result.status).toBe("unknown");
    expect(result.errorCode).toBe("COMMAND_FAILED");
    expect(result.errorMessage).toContain("not a git repository");
  });

  it("caps the commit list at 50 entries", async () => {
    const git = gitService();
    const lines = Array.from({ length: 60 }, (_, index) => `h${index}\tCommit ${index}`);
    const ctx = fakeCtx({
      commands: [
        [FETCH, { code: 0 }],
        [STATUS, { stdout: "" }],
        [REV_LIST, { stdout: "0\t60\n" }],
        [LOG, { stdout: `${lines.join("\n")}\n` }],
        [SHORT_HEAD, { stdout: "old\n" }],
        [SHORT_UPSTREAM, { stdout: "new\n" }],
      ],
    });

    const result = await strategyFor(git).check(ctx, git);

    expect(result.status).toBe("update_available");
    expect((result.details.commits as unknown[]).length).toBe(50);
  });

  it("still reports an update when the commit log cannot be read", async () => {
    const git = gitService();
    const ctx = fakeCtx({
      commands: [
        [FETCH, { code: 0 }],
        [STATUS, { stdout: "" }],
        [REV_LIST, { stdout: "0\t1\n" }],
        [LOG, { code: 128, stderr: "fatal: bad revision" }],
        [SHORT_HEAD, { stdout: "old\n" }],
        [SHORT_UPSTREAM, { stdout: "new\n" }],
      ],
    });

    const result = await strategyFor(git).check(ctx, git);

    expect(result.status).toBe("update_available");
    expect(result.details.commits).toEqual([]);
  });

  it("rejects an unsafe repository path before running commands", async () => {
    const git = gitService({ repoPath: "relative/repo" });
    const ctx = fakeCtx();

    await expect(strategyFor(git).check(ctx, git)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(ctx.commands).toEqual([]);
  });

  it("returns the git strategy from strategyFor and rejects apply until Task 14", async () => {
    const git = gitService();

    expect(strategyFor(git).type).toBe("git");
    await expect(strategyFor(git).apply(fakeCtx(), git, new FakeLogSink())).rejects.toMatchObject({
      code: "APPLY_NOT_SUPPORTED",
    });
  });
});

describe("previewGit", () => {
  it("returns the exact quoted apply commands with a build and systemd status", () => {
    const git = gitService({
      repoPath: "/srv/my app",
      buildCommand: "npm ci && npm run build",
      restartCommand: "sudo -n systemctl restart api.service",
      restartKind: "systemd",
      systemdUnit: "api.service",
    });
    if (git.type !== "git") {
      throw new Error("expected a git service");
    }

    const preview = previewGit(git);

    expect(preview.map((item) => item.command)).toEqual([
      "git -C '/srv/my app' status --porcelain=v1",
      "git -C '/srv/my app' pull --ff-only",
      "cd '/srv/my app' && npm ci && npm run build",
      "sudo -n systemctl restart api.service",
      "systemctl is-active 'api.service'",
    ]);
    expect(preview.every((item) => item.label.trim() !== "")).toBe(true);
  });

  it("uses the compose project and directory for the post-restart status", () => {
    const git = gitService({
      repoPath: "/srv/repo",
      restartCommand: "docker compose up -d",
      restartKind: "compose",
      composeProject: "demo",
      systemdUnit: null,
    });
    if (git.type !== "git") {
      throw new Error("expected a git service");
    }

    expect(previewGit(git).map((item) => item.command)).toEqual([
      "git -C '/srv/repo' status --porcelain=v1",
      "git -C '/srv/repo' pull --ff-only",
      "docker compose up -d",
      "docker compose -p 'demo' --project-directory '/srv/repo' ps --format json",
    ]);
  });

  it("requires a restart command before an update can be applied", () => {
    const git = gitService({ restartCommand: null });
    if (git.type !== "git") {
      throw new Error("expected a git service");
    }

    expect(() => previewGit(git)).toThrow(UpdaterError);
    try {
      previewGit(git);
    } catch (error) {
      expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    }
  });
});

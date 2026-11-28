import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { Service } from "@/lib/domain/service";
import type { GitConfig } from "@/lib/domain/service-config";
import type { CheckResult, ServiceStatus } from "@/lib/domain/types";
import { parseGitLog, parseGitRevList } from "@/lib/discovery/parsers/git";
import type { GitCommitInfo } from "@/lib/discovery/types";
import { UpdaterError, errorCodeOf, type ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";

import {
  applyFailure,
  commandFailure,
  isDiverged,
  previewOf,
  runApplyPlan,
  type ApplyStep,
} from "./apply-step";
import { runUpdaterCommand } from "./docker";
import type { ApplyResult, CommandPreview } from "./types";

export type GitService = Extract<Service, { type: "git" }>;

/**
 * Detailed result of one git check. The strategy narrows it to `CheckResult`
 * while keeping the git-specific values in `details`.
 */
export interface GitCheck {
  status: ServiceStatus;
  currentVersion: string | null;
  availableVersion: string | null;
  updateAvailable: boolean;
  ahead: number | null;
  behind: number | null;
  dirty: boolean | null;
  commits: GitCommitInfo[];
  errorCode?: ErrorCode;
  errorMessage?: string;
}

const MAX_COMMITS = 50;

/** Narrows a generic service to the git variant or fails loudly. */
export function assertGitService(service: Service): GitService {
  if (service.type !== "git") {
    throw new UpdaterError("CONFIG_INVALID", `expected a git service, got "${service.type}"`);
  }
  return service;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function failureDetail(result: ExecResult): string {
  const detail = firstLine(result.stderr) || firstLine(result.stdout);
  return detail === "" ? "" : `: ${detail}`;
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Builds `git -C '<repo>' <args>` with a validated, quoted repository path. */
function gitCommand(repoPath: string, args: string): string {
  return `git -C ${shellQuote(assertSafeAbsolutePath(repoPath, "git repoPath"))} ${args}`;
}

function unknownCheck(
  errorMessage: string,
  errorCode: ErrorCode | undefined,
  partial: Partial<
    Pick<GitCheck, "dirty" | "ahead" | "behind" | "commits" | "currentVersion">
  > = {},
): GitCheck {
  return {
    status: "unknown",
    currentVersion: partial.currentVersion ?? null,
    availableVersion: null,
    updateAvailable: false,
    ahead: partial.ahead ?? null,
    behind: partial.behind ?? null,
    dirty: partial.dirty ?? null,
    commits: partial.commits ?? [],
    ...(errorCode === undefined ? {} : { errorCode }),
    errorMessage,
  };
}

/**
 * Checks a git repository for commits behind its upstream. The check fetches
 * first, then reads the working-tree status, ahead/behind counts, up to 50
 * incoming commits and the HEAD/upstream short hashes. A missing upstream or a
 * detached HEAD is `unknown`, never `ok`; a dirty tree is reported in details
 * but does not hide an available update.
 */
export async function checkGit(ctx: ExecContext, config: GitConfig): Promise<GitCheck> {
  const repoPath = assertSafeAbsolutePath(config.repoPath, "git repoPath");
  const git = (args: string) => gitCommand(repoPath, args);

  try {
    const fetched = await runUpdaterCommand(ctx, git("fetch --prune"));
    if (fetched.code !== 0) {
      return unknownCheck(
        `git fetch failed with exit code ${fetched.code}${failureDetail(fetched)}`,
        "COMMAND_FAILED",
      );
    }

    const statusResult = await runUpdaterCommand(ctx, git("status --porcelain=v1"));
    if (statusResult.code !== 0) {
      return unknownCheck(
        `git status failed with exit code ${statusResult.code}${failureDetail(statusResult)}`,
        "COMMAND_FAILED",
      );
    }
    const dirty = statusResult.stdout.trim() !== "";

    const revList = await runUpdaterCommand(ctx, git("rev-list --left-right --count HEAD...@{u}"));
    if (revList.code !== 0) {
      return unknownCheck(
        `git branch has no upstream or HEAD is detached${failureDetail(revList)}`,
        undefined,
        { dirty },
      );
    }

    let counts: { ahead: number; behind: number };
    try {
      counts = parseGitRevList(revList.stdout);
    } catch {
      return unknownCheck(
        "unexpected git rev-list output; cannot determine ahead/behind counts",
        "COMMAND_FAILED",
        { dirty },
      );
    }

    // The commit list is informational: a failed log must not hide a known
    // behind count or dirty state.
    const logResult = await runUpdaterCommand(
      ctx,
      git(`log --max-count=${MAX_COMMITS} --format='%h%x09%s' HEAD..@{u}`),
    );
    const commits = logResult.code === 0 ? parseGitLog(logResult.stdout).slice(0, MAX_COMMITS) : [];

    const headResult = await runUpdaterCommand(ctx, git("rev-parse --short HEAD"));
    const upstreamResult = await runUpdaterCommand(ctx, git("rev-parse --short @{u}"));
    const currentVersion =
      headResult.code === 0 && headResult.stdout.trim() !== "" ? headResult.stdout.trim() : null;
    const availableVersion =
      upstreamResult.code === 0 && upstreamResult.stdout.trim() !== ""
        ? upstreamResult.stdout.trim()
        : null;

    const status: ServiceStatus = counts.behind > 0 ? "update_available" : "ok";

    return {
      status,
      currentVersion,
      availableVersion,
      updateAvailable: status === "update_available",
      ahead: counts.ahead,
      behind: counts.behind,
      dirty,
      commits,
    };
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    return unknownCheck(errorText(error), errorCodeOf(error));
  }
}

/** Maps a git check into the shared `CheckResult` shape. */
export function gitCheckResult(check: GitCheck): CheckResult {
  return {
    status: check.status,
    currentVersion: check.currentVersion,
    availableVersion: check.availableVersion,
    updateAvailable: check.updateAvailable,
    details: gitCheckDetails(check),
    ...(check.errorCode === undefined ? {} : { errorCode: check.errorCode }),
    ...(check.errorMessage === undefined ? {} : { errorMessage: check.errorMessage }),
  };
}

/** Git-specific values stored in `CheckResult.details`. */
export function gitCheckDetails(check: GitCheck): Record<string, unknown> {
  return {
    ahead: check.ahead,
    behind: check.behind,
    dirty: check.dirty,
    commits: check.commits,
  };
}

function requireCommand(value: string | null, field: string): string {
  const command = typeof value === "string" ? value.trim() : "";
  if (command === "") {
    throw new UpdaterError("CONFIG_INVALID", `${field} is required to apply updates`);
  }
  if (command.includes("\0")) {
    throw new UpdaterError("CONFIG_INVALID", `${field} must not contain NUL bytes`);
  }
  return command;
}

function restartStatusStep(config: GitConfig, repoPath: string): ApplyStep | null {
  const restartKind = config.restartKind;

  if (restartKind === "systemd") {
    const unit = config.systemdUnit?.trim() ?? "";
    if (unit === "" || unit.includes("\0")) {
      return null;
    }
    return {
      role: "status",
      label: "Check service status",
      command: `systemctl is-active ${shellQuote(unit)}`,
    };
  }

  if (restartKind === "compose") {
    const project = config.composeProject?.trim() ?? "";
    if (project.includes("\0")) {
      throw new UpdaterError("CONFIG_INVALID", "compose project must not contain NUL bytes");
    }
    const parts = ["docker", "compose"];
    if (project !== "") {
      parts.push("-p", shellQuote(project));
    }
    parts.push("--project-directory", shellQuote(repoPath), "ps", "--format", "json");
    return { role: "status", label: "Check service status", command: parts.join(" ") };
  }

  return null;
}

/**
 * Returns the exact commands a git update would run. The update is forbidden
 * when no restart command is configured, so the plan fails before any command
 * could be executed.
 */
function gitApplySteps(service: GitService): ApplyStep[] {
  const config = service.config;
  const repoPath = assertSafeAbsolutePath(config.repoPath, "git repoPath");
  const restart = requireCommand(config.restartCommand, "git restartCommand");
  const build = config.buildCommand === null ? "" : config.buildCommand.trim();

  const steps: ApplyStep[] = [
    {
      role: "check-dirty",
      label: "Check working tree",
      command: `git -C ${shellQuote(repoPath)} status --porcelain=v1`,
    },
    {
      role: "git-pull",
      label: "Pull source",
      command: `git -C ${shellQuote(repoPath)} pull --ff-only`,
    },
  ];

  if (build !== "") {
    if (build.includes("\0")) {
      throw new UpdaterError("CONFIG_INVALID", "git buildCommand must not contain NUL bytes");
    }
    steps.push({
      role: "build",
      label: "Build",
      command: `cd ${shellQuote(repoPath)} && ${build}`,
    });
  }

  steps.push({ role: "restart", label: "Restart service", command: restart });

  const status = restartStatusStep(config, repoPath);
  if (status !== null) {
    steps.push(status);
  }

  return steps;
}

/** Returns the exact commands a git update would run. */
export function previewGit(service: GitService): CommandPreview[] {
  return previewOf(gitApplySteps(service));
}

/**
 * Applies a git update. `restartCommand` and the rest of the plan are validated
 * before the first mutation; a dirty tree, failed pull or failed build stops
 * the sequence before restart. Automatic rollback is intentionally absent.
 */
export async function applyGit(
  ctx: ExecContext,
  service: GitService,
  log: LogSink,
): Promise<ApplyResult> {
  assertGitService(service);
  const steps = gitApplySteps(service);

  try {
    return await runApplyPlan(ctx, log, steps, (step, result) => {
      switch (step.role) {
        case "check-dirty":
          return applyFailure("COMMAND_FAILED", commandFailure("git status", result), {
            command: step.command,
          });
        case "git-pull":
          return isDiverged(result)
            ? applyFailure("GIT_DIVERGED", commandFailure("git pull", result), {
                command: step.command,
              })
            : applyFailure("GIT_PULL_FAILED", commandFailure("git pull", result), {
                command: step.command,
              });
        case "build":
          return applyFailure("BUILD_FAILED", commandFailure("build command", result), {
            command: step.command,
          });
        case "restart":
          return applyFailure("RESTART_FAILED", commandFailure("restart command", result), {
            command: step.command,
          });
        default:
          return applyFailure("COMMAND_FAILED", commandFailure("git apply step", result), {
            command: step.command,
          });
      }
    });
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    return applyFailure(errorCodeOf(error), errorText(error), {});
  }
}

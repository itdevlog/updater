import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { CommandPlan, PlannedCommand } from "@/lib/domain/command-plan";
import type { GitConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import type { CheckResult, ServiceStatus } from "@/lib/domain/types";
import { parseGitLog, parseGitStatus } from "@/lib/discovery/parsers/git";
import type { GitCommitInfo } from "@/lib/discovery/types";
import { UpdaterError, type ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";
import { executePlan, gitPullFailureCode } from "./execution";
import { updaterCommand, updaterExecOptions, type ApplyResult } from "./types";

const MAX_COMMITS = 50;
const LOG_FORMAT = "%h%x09%s%x09%cI";

/** Git-specific check result. The fields are also mirrored into `details`. */
export interface GitCheck extends CheckResult {
  ahead: number | null;
  behind: number | null;
  dirty: boolean | null;
  commits: GitCommitInfo[];
}

interface GitState {
  repoPath: string;
  branch: string | null;
  ahead: number | null;
  behind: number | null;
  dirty: boolean | null;
  commits: GitCommitInfo[];
  currentVersion: string | null;
  availableVersion: string | null;
}

/**
 * Checks a git working tree against its upstream. Fetch failures, missing
 * upstreams and detached HEADs are `unknown`, never `ok`.
 */
export async function checkGit(ctx: ExecContext, config: GitConfig): Promise<GitCheck> {
  const repoPath = repoPathOf(config);
  const base = `git -C ${shellQuote(repoPath)}`;

  const fetch = await runCommand(ctx, `${base} fetch --prune`);
  const statusResult = await runCommand(ctx, `${base} status --porcelain=v1 --branch`);

  if (!isUsable(statusResult)) {
    return unknownCheck(repoPath, {
      dirty: null,
      message: "Git status could not be read",
    });
  }

  const statusText = statusResult.stdout;
  if (statusText.trim().length === 0) {
    return unknownCheck(repoPath, {
      dirty: null,
      message: "Git status output was empty",
    });
  }

  const status = parseGitStatus(statusText);
  if (!hasBranchHeader(statusText)) {
    return unknownCheck(repoPath, {
      dirty: status.dirty,
      message: "Git status output has no valid branch header",
    });
  }
  if (status.branch === null) {
    return unknownCheck(repoPath, {
      dirty: status.dirty,
      message: "Git repository has a detached HEAD",
    });
  }

  const branch = status.branch;
  const headResult = await runCommand(ctx, `${base} rev-parse --short HEAD`);
  const currentVersion = usableStdout(headResult);

  const revList = await runCommand(ctx, `${base} rev-list --left-right --count HEAD...@{u}`);
  const aheadBehind = isUsable(revList) ? parseStrictAheadBehind(revList.stdout) : null;
  if (aheadBehind === null) {
    return unknownCheck(repoPath, {
      branch,
      dirty: status.dirty,
      currentVersion,
      message: "Git upstream ahead/behind output was empty or malformed",
    });
  }

  const { ahead, behind } = aheadBehind;

  const upstreamResult = await runCommand(ctx, `${base} rev-parse --short @{u}`);
  const availableVersion = usableStdout(upstreamResult);
  if (availableVersion === null) {
    return unknownCheck(repoPath, {
      branch,
      dirty: status.dirty,
      ahead,
      behind,
      currentVersion,
      message: "Git repository has no non-empty upstream revision",
    });
  }
  const logResult = await runCommand(
    ctx,
    `${base} log --format=${shellQuote(LOG_FORMAT)} --max-count=${MAX_COMMITS} HEAD..@{u}`,
  );
  const commits = isUsable(logResult) ? parseGitCommits(logResult.stdout) : [];

  const fetchFailed = !isUsable(fetch);
  const resultStatus: ServiceStatus = fetchFailed
    ? "unknown"
    : behind > 0
      ? "update_available"
      : "ok";

  const state: GitState = {
    repoPath,
    branch,
    ahead,
    behind,
    dirty: status.dirty,
    commits,
    currentVersion,
    availableVersion,
  };

  return {
    status: resultStatus,
    currentVersion,
    availableVersion,
    updateAvailable: resultStatus === "update_available",
    details: detailsOf(state),
    ahead,
    behind,
    dirty: status.dirty,
    commits,
    ...(fetchFailed
      ? {
          errorCode: "COMMAND_FAILED" as const,
          errorMessage: "Git fetch failed",
        }
      : {}),
  };
}

/**
 * Builds the immutable git command plan. The restart command is mandatory:
 * without it the service cannot be applied safely.
 */
export function previewGit(service: ServiceOfType<"git">): CommandPlan {
  const config = service.config;
  const repoPath = repoPathOf(config);
  const restartCommand = requireRestartCommand(config);
  const base = `git -C ${shellQuote(repoPath)}`;
  const steps: PlannedCommand[] = [
    {
      phase: "preflight",
      command: `out=$(git -C ${shellQuote(repoPath)} status --porcelain=v1) || exit 2; [ -z "$out" ] || exit 1`,
      mutating: false,
      stopOnFailure: true,
      labelKey: "updates.git.checkDirty",
    },
    {
      phase: "mutate",
      command: `${base} pull --ff-only`,
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.pull",
    },
  ];

  if (config.buildCommand !== null && config.buildCommand.trim().length > 0) {
    steps.push({
      phase: "mutate",
      command: `cd ${shellQuote(repoPath)} && bash -lc ${shellQuote(config.buildCommand)}`,
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.build",
    });
  }

  steps.push({
    phase: "mutate",
    command: restartCommand,
    mutating: true,
    stopOnFailure: true,
    labelKey: "updates.git.restart",
  });

  const postcheck = postcheckStep(config);
  if (postcheck !== null) {
    steps.push(postcheck);
  }

  return { version: 1, steps };
}

/** Executes exactly the supplied immutable plan. */
export async function applyGit(
  ctx: ExecContext,
  service: ServiceOfType<"git">,
  log: LogSink,
  plan: CommandPlan,
): Promise<ApplyResult> {
  repoPathOf(service.config);
  requireRestartCommand(service.config);

  return executePlan(ctx, log, plan, gitFailureCode);
}

function gitFailureCode(step: PlannedCommand, result: ExecResult | null): ErrorCode {
  switch (step.labelKey) {
    case "updates.git.checkDirty":
      return result !== null && result.truncated !== true && result.code === 1
        ? "GIT_DIRTY"
        : "COMMAND_FAILED";
    case "updates.git.pull":
      return gitPullFailureCode(result);
    case "updates.git.build":
      return "BUILD_FAILED";
    case "updates.git.restart":
      return "RESTART_FAILED";
    default:
      return "COMMAND_FAILED";
  }
}

function postcheckStep(config: GitConfig): PlannedCommand | null {
  if (config.restartKind === "systemd" && hasText(config.systemdUnit)) {
    return {
      phase: "postcheck",
      command: `systemctl is-active ${shellQuote(config.systemdUnit)}`,
      mutating: false,
      stopOnFailure: false,
      labelKey: "updates.systemd.active",
    };
  }

  if (config.restartKind === "compose" && hasText(config.composeProject)) {
    return {
      phase: "postcheck",
      command: `docker compose -p ${shellQuote(config.composeProject)} ps --format json`,
      mutating: false,
      stopOnFailure: false,
      labelKey: "updates.compose.status",
    };
  }

  return null;
}

function unknownCheck(
  repoPath: string,
  state: {
    branch?: string | null;
    ahead?: number | null;
    behind?: number | null;
    dirty?: boolean | null;
    currentVersion?: string | null;
    message: string;
  },
): GitCheck {
  const resolved: GitState = {
    repoPath,
    branch: state.branch ?? null,
    ahead: state.ahead ?? null,
    behind: state.behind ?? null,
    dirty: state.dirty ?? null,
    commits: [],
    currentVersion: state.currentVersion ?? null,
    availableVersion: null,
  };

  return {
    status: "unknown",
    currentVersion: resolved.currentVersion,
    availableVersion: null,
    updateAvailable: false,
    details: detailsOf(resolved),
    ahead: resolved.ahead,
    behind: resolved.behind,
    dirty: resolved.dirty,
    commits: [],
    errorCode: "COMMAND_FAILED",
    errorMessage: state.message,
  };
}

function detailsOf(state: GitState): Record<string, unknown> {
  return {
    repoPath: state.repoPath,
    branch: state.branch,
    ahead: state.ahead,
    behind: state.behind,
    dirty: state.dirty,
    commits: state.commits,
  };
}

function hasBranchHeader(text: string): boolean {
  return text
    .split(/\r?\n/)
    .some((line) => line.startsWith("## ") && line.slice(3).trim().length > 0);
}

function parseStrictAheadBehind(text: string): { ahead: number; behind: number } | null {
  const trimmed = text.trim();
  if (!/^\d+\s+\d+$/.test(trimmed)) {
    return null;
  }

  const [aheadText, behindText] = trimmed.split(/\s+/);
  const ahead = Number(aheadText);
  const behind = Number(behindText);
  if (!Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind) || ahead < 0 || behind < 0) {
    return null;
  }

  return { ahead, behind };
}

function parseGitCommits(text: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = [];

  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) {
      continue;
    }

    const commit = parseGitLog(line);
    if (commit !== null) {
      commits.push(commit);
    }
    if (commits.length >= MAX_COMMITS) {
      break;
    }
  }

  return commits;
}

function repoPathOf(config: GitConfig): string {
  return assertSafeAbsolutePath(config.repoPath, "git repoPath");
}

function requireRestartCommand(config: GitConfig): string {
  if (!hasText(config.restartCommand)) {
    throw new UpdaterError(
      "CONFIG_INVALID",
      "Git restartCommand is required to apply repository updates",
    );
  }

  return config.restartCommand.trim();
}

async function runCommand(ctx: ExecContext, command: string): Promise<ExecResult | null> {
  try {
    return await ctx.executor.exec(updaterCommand(command), updaterExecOptions(ctx));
  } catch {
    return null;
  }
}

function isUsable(result: ExecResult | null): result is ExecResult {
  return result !== null && result.code === 0 && result.truncated !== true;
}

function usableStdout(result: ExecResult | null): string | null {
  if (!isUsable(result)) {
    return null;
  }

  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

function hasText(value: string | null): value is string {
  return value !== null && value.trim().length > 0;
}

import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { CommandPlan, PlannedCommand } from "@/lib/domain/command-plan";
import type { ComposeConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import type { CheckResult, ServiceStatus } from "@/lib/domain/types";
import { parseComposeConfig } from "@/lib/discovery/parsers/compose";
import type { ComposeConfigInfo } from "@/lib/discovery/types";
import { parseGitRevList, parseGitStatus } from "@/lib/discovery/parsers/git";
import type { ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";
import { inspectImages } from "./docker";
import { executePlan, gitPullFailureCode } from "./execution";
import { updaterCommand, updaterExecOptions, type ApplyResult } from "./types";

interface ComposeBuildServiceCheck {
  name: string;
  status: ServiceStatus;
  branch: string | null;
  dirty: boolean | null;
  behind: number | null;
  errorCode?: "COMMAND_FAILED";
  errorMessage?: string;
}

interface WorkdirGitState {
  status: ServiceStatus;
  branch: string | null;
  dirty: boolean | null;
  behind: number | null;
  errorCode?: "COMMAND_FAILED";
  errorMessage?: string;
}

/**
 * Checks a Compose project: effective images from `docker compose config` and,
 * for build services, the git-behind state of the project workdir.
 */
export async function checkCompose(
  ctx: ExecContext,
  service: ServiceOfType<"compose">,
): Promise<CheckResult> {
  const command = updaterCommand(`${composeBase(service.config)} config --format json`);

  let result;
  try {
    result = await ctx.executor.exec(command, updaterExecOptions(ctx));
  } catch (error) {
    return composeError(`Compose config failed: ${errorMessage(error)}`);
  }

  if (result.code !== 0) {
    return composeError(
      `Compose config failed with exit code ${result.code}${
        result.stderr.trim().length > 0 ? `: ${result.stderr.trim()}` : ""
      }`,
    );
  }

  if (result.truncated === true) {
    return composeError("Compose config output was truncated");
  }

  const config = parseComposeConfigDocument(result.stdout);
  if (config === null) {
    return composeError("Compose config returned malformed or service-less JSON");
  }

  const imageResult = await inspectImages(ctx, config.images);
  // Only stored build services are owned by the immutable plan. Effective
  // config may reveal extra build sections, but checking them would create an
  // update that `previewCompose` will never pull or build.
  const buildNames = plannedBuildServices(service);
  const buildServices =
    buildNames.length > 0 ? await checkBuildServices(ctx, service.config.workdir, buildNames) : [];

  const status = aggregateStatus([
    imageResult.status,
    ...buildServices.map((build) => build.status),
  ]);

  return {
    status,
    currentVersion: null,
    availableVersion: null,
    updateAvailable: status === "update_available",
    details: {
      arch: imageResult.arch,
      images: imageResult.images,
      buildServices,
    },
  };
}

/**
 * Builds the immutable Compose command plan. Preview delegates here through
 * `previewFromPlan`, so a preview always describes exactly the stored plan.
 */
export function previewCompose(service: ServiceOfType<"compose">): CommandPlan {
  const base = composeBase(service.config);
  const gitBase = `git -C ${shellQuote(service.config.workdir)}`;
  const hasBuildServices = plannedBuildServices(service).length > 0;
  const steps: PlannedCommand[] = [];

  if (hasBuildServices) {
    steps.push({
      phase: "preflight",
      command: `${gitBase} status --porcelain=v1 --branch`,
      mutating: false,
      stopOnFailure: true,
      labelKey: "updates.git.checkDirty",
    });
    steps.push({
      phase: "mutate",
      command: `${gitBase} pull --ff-only`,
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.pull",
    });
  }

  steps.push({
    phase: "mutate",
    command: `${base} pull`,
    mutating: true,
    stopOnFailure: true,
    labelKey: "updates.compose.pull",
  });

  if (hasBuildServices) {
    steps.push({
      phase: "mutate",
      command: `${base} build`,
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.compose.build",
    });
  }

  steps.push({
    phase: "mutate",
    command: `${base} up -d`,
    mutating: true,
    stopOnFailure: true,
    labelKey: "updates.compose.up",
  });
  steps.push({
    phase: "postcheck",
    command: `${base} ps --format json`,
    mutating: false,
    stopOnFailure: false,
    labelKey: "updates.compose.status",
  });

  return { version: 1, steps };
}

/**
 * Executes exactly the supplied immutable plan. The preflight dirty check in
 * the Task 11 plan prints porcelain output, so its result is inspected instead
 * of being re-derived into a different command.
 */
export async function applyCompose(
  ctx: ExecContext,
  service: ServiceOfType<"compose">,
  log: LogSink,
  plan: CommandPlan,
): Promise<ApplyResult> {
  composeBase(service.config);

  return executePlan(ctx, log, plan, composeFailureCode, inspectComposeStep);
}

function composeFailureCode(step: PlannedCommand, result: ExecResult | null): ErrorCode {
  switch (step.labelKey) {
    case "updates.git.pull":
      return gitPullFailureCode(result);
    case "updates.compose.pull":
      return "COMPOSE_PULL_FAILED";
    case "updates.compose.build":
      return "BUILD_FAILED";
    case "updates.compose.up":
      return "COMPOSE_UP_FAILED";
    default:
      return "COMMAND_FAILED";
  }
}

function inspectComposeStep(step: PlannedCommand, result: ExecResult): ErrorCode | null {
  if (step.labelKey !== "updates.git.checkDirty") {
    return null;
  }

  return parseGitStatus(result.stdout).dirty ? "GIT_DIRTY" : null;
}

/**
 * The exact build-service set owned by the immutable plan. Check and plan both
 * derive from this single function so a check can never be driven by a build
 * service the plan will not update.
 */
function plannedBuildServices(service: ServiceOfType<"compose">): string[] {
  return unique(service.config.buildServices);
}

function composeBase(config: ComposeConfig): string {
  assertSafeAbsolutePath(config.workdir, "compose workdir");
  const args = ["docker", "compose", "-p", shellQuote(config.projectName)];

  for (const configFile of config.configFiles) {
    assertSafeAbsolutePath(configFile, "compose config file");
    args.push("-f", shellQuote(configFile));
  }

  args.push("--project-directory", shellQuote(config.workdir));
  return args.join(" ");
}

async function checkBuildServices(
  ctx: ExecContext,
  workdir: string,
  names: string[],
): Promise<ComposeBuildServiceCheck[]> {
  const git = await inspectWorkdirGit(ctx, workdir);

  return names.map((name) => ({
    name,
    status: git.status,
    branch: git.branch,
    dirty: git.dirty,
    behind: git.behind,
    ...(git.errorCode === undefined ? {} : { errorCode: git.errorCode }),
    ...(git.errorMessage === undefined ? {} : { errorMessage: git.errorMessage }),
  }));
}

async function inspectWorkdirGit(ctx: ExecContext, workdir: string): Promise<WorkdirGitState> {
  const base = `git -C ${shellQuote(workdir)}`;
  const fetch = await runCommand(ctx, `${base} fetch --prune`);
  const statusResult = await runCommand(ctx, `${base} status --porcelain=v1 --branch`);

  if (statusResult === null || statusResult.code !== 0 || statusResult.truncated === true) {
    return {
      status: "unknown",
      branch: null,
      dirty: null,
      behind: null,
      errorCode: "COMMAND_FAILED",
      errorMessage: "Git status for the Compose workdir could not be read",
    };
  }

  const status = parseGitStatus(statusResult.stdout);
  if (status.branch === null) {
    return {
      status: "unknown",
      branch: null,
      dirty: status.dirty,
      behind: null,
      errorCode: "COMMAND_FAILED",
      errorMessage: "Compose workdir is detached or has no upstream branch",
    };
  }

  const revList = await runCommand(ctx, `${base} rev-list --left-right --count HEAD...@{u}`);
  if (revList === null || revList.code !== 0 || revList.truncated === true) {
    return {
      status: "unknown",
      branch: status.branch,
      dirty: status.dirty,
      behind: null,
      errorCode: "COMMAND_FAILED",
      errorMessage: "Compose workdir has no readable upstream branch",
    };
  }

  const { behind } = parseGitRevList(revList.stdout);
  const fetchFailed = fetch === null || fetch.code !== 0 || fetch.truncated === true;

  return {
    status: fetchFailed ? "unknown" : behind > 0 ? "update_available" : "ok",
    branch: status.branch,
    dirty: status.dirty,
    behind,
    ...(fetchFailed
      ? {
          errorCode: "COMMAND_FAILED" as const,
          errorMessage: "Git fetch for the Compose workdir failed",
        }
      : {}),
  };
}

async function runCommand(ctx: ExecContext, command: string) {
  try {
    return await ctx.executor.exec(updaterCommand(command), updaterExecOptions(ctx));
  } catch {
    return null;
  }
}

function parseComposeConfigDocument(text: string): ComposeConfigInfo | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || !isRecord(parsed.services)) {
    return null;
  }

  return parseComposeConfig(trimmed);
}

function composeError(message: string): CheckResult {
  return {
    status: "error",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    details: { arch: null, images: [], buildServices: [] },
    errorCode: "COMPOSE_CONFIG_FAILED",
    errorMessage: message,
  };
}

function aggregateStatus(statuses: ServiceStatus[]): ServiceStatus {
  if (statuses.includes("error")) {
    return "error";
  }
  if (statuses.includes("update_available")) {
    return "update_available";
  }
  if (statuses.includes("unknown")) {
    return "unknown";
  }

  return "ok";
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

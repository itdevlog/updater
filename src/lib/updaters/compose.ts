import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { Service } from "@/lib/domain/service";
import type { ComposeConfig } from "@/lib/domain/service-config";
import type { CheckResult, ServiceStatus } from "@/lib/domain/types";
import { parseComposeConfig } from "@/lib/discovery/parsers/compose";
import { parseGitStatus } from "@/lib/discovery/parsers/git";
import { errorCodeOf, UpdaterError } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";

import {
  applyFailure,
  commandFailure,
  isDiverged,
  previewOf,
  runApplyPlan,
  type ApplyStep,
} from "./apply-step";
import { inspectImages, runUpdaterCommand } from "./docker";
import type { ApplyResult, CommandPreview } from "./types";

export type ComposeService = Extract<Service, { type: "compose" }>;

interface BuildCheck {
  service: string;
  status: "ok" | "update_available" | "unknown";
  repo: boolean;
  behind: number | null;
  ahead: number | null;
  dirty: boolean | null;
  error?: string;
}

interface ComposeCommandConfig {
  /** `null` means Compose derives the project name from `--project-directory`. */
  projectName: string | null;
  configFiles: string[];
  workdir: string;
}

/** Narrows a generic service to the compose variant or fails loudly. */
export function assertComposeService(service: Service): ComposeService {
  if (service.type !== "compose") {
    throw new UpdaterError("CONFIG_INVALID", `expected a compose service, got "${service.type}"`);
  }
  return service;
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function failureDetail(result: ExecResult): string {
  const detail = firstLine(result.stderr) || firstLine(result.stdout);
  return detail === "" ? "" : `: ${detail}`;
}

/**
 * Builds `docker compose [-p <project>] -f <file>... --project-directory
 * <workdir>`. A null project name is omitted rather than invented. Every
 * server-derived value is validated and shell-quoted.
 */
function composeBaseCommand(config: ComposeCommandConfig): string {
  const projectName = config.projectName === null ? null : config.projectName.trim();
  if (projectName !== null && (projectName === "" || projectName.includes("\0"))) {
    throw new UpdaterError("CONFIG_INVALID", "compose project name must be a non-empty value");
  }
  if (config.configFiles.length === 0) {
    throw new UpdaterError("CONFIG_INVALID", "compose configFiles must contain at least one path");
  }

  const workdir = assertSafeAbsolutePath(config.workdir, "compose workdir");
  const parts = ["docker", "compose"];
  if (projectName !== null) {
    parts.push("-p", shellQuote(projectName));
  }
  for (const file of config.configFiles) {
    parts.push("-f", shellQuote(assertSafeAbsolutePath(file, "compose configFiles")));
  }
  parts.push("--project-directory", shellQuote(workdir));

  return parts.join(" ");
}

function composeConfigCommand(config: ComposeCommandConfig): string {
  return `${composeBaseCommand(config)} config --format json`;
}

function configError(message: string): CheckResult {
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

function isNotARepository(result: ExecResult): boolean {
  return /not a git repository/i.test(`${result.stderr}\n${result.stdout}`);
}

/**
 * Probes whether `workdir` is inside a git work tree at apply time. Preview is
 * synchronous and cannot probe, so its git steps are best-effort: when the
 * workdir is not a git repository the git pull step is skipped at runtime and
 * the plan proceeds straight to pull/build/up. Any other failure (for example
 * git not installed) keeps the git steps so a real error still surfaces.
 */
async function isGitRepository(ctx: ExecContext, workdir: string): Promise<boolean> {
  const result = await runUpdaterCommand(
    ctx,
    `git -C ${shellQuote(workdir)} rev-parse --is-inside-work-tree`,
  );
  if (result.code === 0) {
    return result.stdout.trim() === "true";
  }
  if (isNotARepository(result)) {
    return false;
  }
  return true;
}

function buildCheck(service: string, values: Omit<BuildCheck, "service">): BuildCheck {
  return { service, ...values };
}

async function checkBuildServices(ctx: ExecContext, config: ComposeConfig): Promise<BuildCheck[]> {
  const names = config.buildServices;
  if (names.length === 0) {
    return [];
  }

  const workdir = assertSafeAbsolutePath(config.workdir, "compose workdir");
  const git = (args: string) => `git -C ${shellQuote(workdir)} ${args}`;

  try {
    const fetched = await runUpdaterCommand(ctx, git("fetch --prune"));
    if (fetched.code !== 0) {
      if (isNotARepository(fetched)) {
        return names.map((name) =>
          buildCheck(name, {
            status: "ok",
            repo: false,
            behind: null,
            ahead: null,
            dirty: null,
          }),
        );
      }
      const error = `git fetch failed with exit code ${fetched.code}${failureDetail(fetched)}`;
      return names.map((name) =>
        buildCheck(name, {
          status: "unknown",
          repo: true,
          behind: null,
          ahead: null,
          dirty: null,
          error,
        }),
      );
    }

    const statusResult = await runUpdaterCommand(ctx, git("status --porcelain=v1 --branch"));
    if (statusResult.code !== 0) {
      if (isNotARepository(statusResult)) {
        return names.map((name) =>
          buildCheck(name, {
            status: "ok",
            repo: false,
            behind: null,
            ahead: null,
            dirty: null,
          }),
        );
      }
      const error = `git status failed with exit code ${statusResult.code}${failureDetail(statusResult)}`;
      return names.map((name) =>
        buildCheck(name, {
          status: "unknown",
          repo: true,
          behind: null,
          ahead: null,
          dirty: null,
          error,
        }),
      );
    }

    const status = parseGitStatus(statusResult.stdout);
    if (status.upstream === null) {
      return names.map((name) =>
        buildCheck(name, {
          status: "unknown",
          repo: true,
          behind: null,
          ahead: status.ahead,
          dirty: status.dirty,
          error: "git branch has no upstream",
        }),
      );
    }

    const checkStatus: BuildCheck["status"] = status.behind > 0 ? "update_available" : "ok";
    return names.map((name) =>
      buildCheck(name, {
        status: checkStatus,
        repo: true,
        behind: status.behind,
        ahead: status.ahead,
        dirty: status.dirty,
      }),
    );
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    const message = errorText(error);
    return names.map((name) =>
      buildCheck(name, {
        status: "unknown",
        repo: true,
        behind: null,
        ahead: null,
        dirty: null,
        error: message,
      }),
    );
  }
}

function aggregateStatus(
  imageStatus: "ok" | "update_available" | "unknown",
  builds: BuildCheck[],
): ServiceStatus {
  if (
    imageStatus === "update_available" ||
    builds.some((build) => build.status === "update_available")
  ) {
    return "update_available";
  }
  if (imageStatus === "unknown" || builds.some((build) => build.status === "unknown")) {
    return "unknown";
  }
  return "ok";
}

/**
 * Checks a Compose project: reads its effective config, compares every image
 * digest against the registry for the server architecture, and checks
 * git-behind for build services. Registry failures produce `unknown`, never a
 * false "no updates".
 */
export async function checkCompose(
  ctx: ExecContext,
  service: ComposeService,
): Promise<CheckResult> {
  const config = service.config;
  const command = composeConfigCommand(config);

  let result: ExecResult;
  try {
    result = await runUpdaterCommand(ctx, command);
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    return configError(errorText(error));
  }

  if (result.code !== 0) {
    return configError(
      `docker compose config failed with exit code ${result.code}${failureDetail(result)}`,
    );
  }

  let images: string[];
  try {
    const parsed = parseComposeConfig(result.stdout);
    images = [
      ...new Set(
        parsed.services.map((entry) => entry.image?.trim() ?? "").filter((image) => image !== ""),
      ),
    ];
  } catch (error) {
    return configError(errorText(error));
  }

  const imageResult = await inspectImages(ctx, images);
  const buildResults = await checkBuildServices(ctx, config);
  const status = aggregateStatus(imageResult.status, buildResults);

  return {
    status,
    currentVersion: null,
    availableVersion: null,
    updateAvailable: status === "update_available",
    details: {
      arch: imageResult.arch,
      images: imageResult.images,
      buildServices: buildResults,
    },
  };
}

/**
 * Returns the exact, quoted commands an update would run. Git steps are only
 * included when the project has build services, matching apply semantics.
 */
function composeApplySteps(service: ComposeService): ApplyStep[] {
  const config = service.config;
  const base = composeBaseCommand(config);
  const workdir = assertSafeAbsolutePath(config.workdir, "compose workdir");
  const steps: ApplyStep[] = [];

  if (config.buildServices.length > 0) {
    steps.push({
      role: "check-dirty",
      label: "Check working tree",
      command: `git -C ${shellQuote(workdir)} status --porcelain=v1`,
    });
    steps.push({
      role: "git-pull",
      label: "Pull source",
      command: `git -C ${shellQuote(workdir)} pull --ff-only`,
    });
  }

  steps.push({ role: "pull-images", label: "Pull images", command: `${base} pull` });
  if (config.buildServices.length > 0) {
    steps.push({ role: "build", label: "Build services", command: `${base} build` });
  }
  steps.push({ role: "up", label: "Recreate containers", command: `${base} up -d` });
  steps.push({
    role: "status",
    label: "Show container status",
    command: `${base} ps --format json`,
  });

  return steps;
}

/** Returns the exact, quoted commands an update would run. */
export function previewCompose(service: ComposeService): CommandPreview[] {
  return previewOf(composeApplySteps(service));
}

/**
 * Applies a Compose update. Source, image and build failures stop the sequence
 * before containers are recreated; the final `ps` probe is informational.
 */
export async function applyCompose(
  ctx: ExecContext,
  service: ComposeService,
  log: LogSink,
): Promise<ApplyResult> {
  assertComposeService(service);
  const allSteps = composeApplySteps(service);

  let steps: ApplyStep[] = allSteps;
  if (service.config.buildServices.length > 0) {
    const workdir = assertSafeAbsolutePath(service.config.workdir, "compose workdir");
    let repo = true;
    try {
      repo = await isGitRepository(ctx, workdir);
    } catch (error) {
      if (ctx.signal.aborted) {
        throw error;
      }
      // Keep the git steps on transport failure so the error still surfaces.
      repo = true;
    }
    if (!repo) {
      log.info("Working directory is not a git repository; skipping git pull");
      steps = allSteps.filter(
        (step) => step.role !== "check-dirty" && step.role !== "git-pull",
      );
    }
  }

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
        case "pull-images":
          return applyFailure(
            "COMPOSE_PULL_FAILED",
            commandFailure("docker compose pull", result),
            {
              command: step.command,
            },
          );
        case "build":
          return applyFailure("BUILD_FAILED", commandFailure("docker compose build", result), {
            command: step.command,
          });
        case "up":
          return applyFailure("COMPOSE_UP_FAILED", commandFailure("docker compose up", result), {
            command: step.command,
          });
        default:
          return applyFailure("COMMAND_FAILED", commandFailure("compose command", result), {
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

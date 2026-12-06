import { privilegedCommand, shellQuote } from "@/lib/domain/command";
import type { CommandPlan, PlannedCommand } from "@/lib/domain/command-plan";
import type { GitConfig } from "@/lib/domain/service-config";
import type { ServiceOfType } from "@/lib/domain/service";
import type { CheckResult } from "@/lib/domain/types";
import { parseSystemctlShow } from "@/lib/discovery/parsers/systemd";
import { UpdaterError, type ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";
import { executePlan } from "./execution";
import { applyGit, checkGit, previewGit } from "./git";
import { updaterCommand, updaterExecOptions, type ApplyResult } from "./types";

const SHOW_PROPERTIES = "ActiveState,SubState,ExecMainStartTimestamp";
const VERSION_MAX_OUTPUT_BYTES = 16 * 1024;
const VERSION_MAX_LENGTH = 200;

/** Retained for API compatibility; plans now choose the branch remotely. */
export interface SystemdPlanOptions {
  isRoot?: boolean;
}

/**
 * Reads the unit state. A unit with an update command cannot prove whether an
 * update is available until apply, so its check status stays `unknown`.
 */
export async function checkSystemd(
  ctx: ExecContext,
  service: ServiceOfType<"systemd">,
): Promise<CheckResult> {
  const config = service.config;
  const show = await runCommand(
    ctx,
    `systemctl show ${shellQuote(config.unit)} --property=${SHOW_PROPERTIES}`,
  );

  if (!isUsable(show)) {
    return {
      status: "unknown",
      currentVersion: null,
      availableVersion: null,
      updateAvailable: false,
      details: {
        unit: config.unit,
        repoPath: config.repoPath,
        activeState: null,
        subState: null,
        execMainStartTimestamp: null,
        updateCommandPresent: hasText(config.updateCommand),
      },
      errorCode: "COMMAND_FAILED",
      errorMessage: "systemd unit state could not be read",
    };
  }

  const details = parseSystemctlShow(show.stdout);
  const baseDetails = {
    unit: config.unit,
    repoPath: config.repoPath,
    activeState: details.activeState,
    subState: details.subState,
    execMainStartTimestamp: details.execMainStartTimestamp,
    updateCommandPresent: hasText(config.updateCommand),
  };

  if (config.repoPath !== null) {
    const git = await checkGit(ctx, gitConfigFor(service));
    const status = combinedGitStatus(git.status, details.activeState);

    return {
      status,
      currentVersion: git.currentVersion ?? details.execMainStartTimestamp,
      availableVersion: git.availableVersion,
      updateAvailable: status === "update_available",
      details: { ...baseDetails, git: git.details },
      ...(git.errorCode === undefined ? {} : { errorCode: git.errorCode }),
      ...(git.errorMessage === undefined ? {} : { errorMessage: git.errorMessage }),
    };
  }

  const versionCommand = nonEmpty(config.versionCommand);
  const latestVersionCommand = nonEmpty(config.latestVersionCommand);

  if (versionCommand !== null && latestVersionCommand !== null) {
    const versionDetails = {
      ...baseDetails,
      versionCommandPresent: true,
      latestVersionCommandPresent: true,
    };
    const installed = await readVersion(ctx, versionCommand, "Installed");
    if (!installed.ok) {
      return unknownVersion(versionDetails, installed, null);
    }

    const latest = await readVersion(ctx, latestVersionCommand, "Latest");
    if (!latest.ok) {
      return unknownVersion(versionDetails, null, latest, installed.value);
    }

    const different = installed.value !== latest.value;
    return {
      status: different ? "update_available" : "ok",
      currentVersion: installed.value,
      availableVersion: latest.value,
      updateAvailable: different,
      details: {
        ...versionDetails,
        installedVersion: installed.value,
        latestVersion: latest.value,
      },
    };
  }

  if (versionCommand !== null || latestVersionCommand !== null) {
    return {
      status: "unknown",
      currentVersion: null,
      availableVersion: null,
      updateAvailable: false,
      details: {
        ...baseDetails,
        versionCommandPresent: versionCommand !== null,
        latestVersionCommandPresent: latestVersionCommand !== null,
        installedVersion: null,
        latestVersion: null,
      },
      errorCode: "CONFIG_INVALID",
      errorMessage:
        "Both versionCommand and latestVersionCommand must be configured for version checks",
    };
  }

  if (hasText(config.updateCommand)) {
    return {
      status: "unknown",
      currentVersion: details.execMainStartTimestamp,
      availableVersion: null,
      updateAvailable: false,
      details: baseDetails,
    };
  }

  return {
    status: details.activeState === "active" ? "ok" : "unknown",
    currentVersion: details.execMainStartTimestamp,
    availableVersion: null,
    updateAvailable: false,
    details: baseDetails,
  };
}

/**
 * Builds the systemd plan. A unit linked to a git repository delegates to the
 * git plan so the restart target is owned by exactly one service. A standalone
 * unit requires an explicit update command.
 */
export function previewSystemd(
  service: ServiceOfType<"systemd">,
  _options: SystemdPlanOptions = {},
): CommandPlan {
  void _options;
  const config = service.config;
  if (config.repoPath !== null) {
    return previewGit(gitServiceFor(service));
  }
  if (!hasText(config.updateCommand)) {
    return { version: 1, steps: [] };
  }

  const unit = shellQuote(config.unit);
  const steps: PlannedCommand[] = [
    {
      phase: "mutate",
      command: privilegedUserCommand(config.updateCommand.trim()),
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.systemd.update",
    },
    {
      phase: "mutate",
      command: privilegedCommand(`systemctl restart ${unit}`),
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.systemd.restart",
    },
    {
      phase: "postcheck",
      command: `systemctl is-active ${unit}`,
      mutating: false,
      stopOnFailure: false,
      labelKey: "updates.systemd.active",
    },
    {
      phase: "postcheck",
      command: `systemctl status --no-pager -n 5 ${unit}`,
      mutating: false,
      stopOnFailure: false,
      labelKey: "updates.systemd.status",
    },
  ];

  return { version: 1, steps };
}

/** Executes exactly the supplied plan for a standalone unit or its git plan. */
export async function applySystemd(
  ctx: ExecContext,
  service: ServiceOfType<"systemd">,
  log: LogSink,
  plan: CommandPlan,
): Promise<ApplyResult> {
  if (service.config.repoPath !== null) {
    return applyGit(ctx, gitServiceFor(service), log, plan);
  }

  if (!hasText(service.config.updateCommand)) {
    throw new UpdaterError("CONFIG_INVALID", "systemd updateCommand is required to apply updates");
  }

  return executePlan(ctx, log, plan, systemdFailureCode);
}

/**
 * User-provided update commands may already select their own privilege. Leave a
 * leading `sudo ...` untouched; otherwise add the same root/non-root branch as
 * the restart so root-only hosts never depend on sudo.
 */
function privilegedUserCommand(command: string): string {
  return /^\s*sudo(?:\s|$)/.test(command) ? command : privilegedCommand(command);
}

function systemdFailureCode(step: PlannedCommand): ErrorCode {
  return step.labelKey === "updates.systemd.restart" ? "SYSTEMD_RESTART_FAILED" : "COMMAND_FAILED";
}

function gitConfigFor(service: ServiceOfType<"systemd">): GitConfig {
  return {
    repoPath: service.config.repoPath as string,
    branch: null,
    remote: null,
    buildCommand: null,
    restartCommand: `systemctl restart ${shellQuote(service.config.unit)}`,
    restartKind: "systemd",
    systemdUnit: service.config.unit,
    composeProject: null,
  };
}

/**
 * Presents a repository-linked systemd unit through the git strategy. The
 * sudo prefix follows the checked-in root/non-root convention; callers that
 * only have the immutable strategy interface see the non-root default.
 */
function gitServiceFor(service: ServiceOfType<"systemd">): ServiceOfType<"git"> {
  const restartCommand = privilegedCommand(`systemctl restart ${shellQuote(service.config.unit)}`);

  return {
    id: service.id,
    serverId: service.serverId,
    type: "git",
    name: service.name,
    identifier: service.identifier,
    path: service.path,
    config: {
      repoPath: service.config.repoPath as string,
      branch: null,
      remote: null,
      buildCommand: null,
      restartCommand,
      restartKind: "systemd",
      systemdUnit: service.config.unit,
      composeProject: null,
    },
    state: service.state,
    previousState: service.previousState,
    status: service.status,
    currentVersion: service.currentVersion,
    availableVersion: service.availableVersion,
    updateAvailable: service.updateAvailable,
    lastCheckedAt: service.lastCheckedAt,
    lastAppliedAt: service.lastAppliedAt,
    lastError: service.lastError,
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  };
}

function combinedGitStatus(
  gitStatus: CheckResult["status"],
  activeState: string | null,
): CheckResult["status"] {
  if (gitStatus === "error") {
    return "error";
  }
  if (gitStatus === "unknown") {
    return "unknown";
  }
  if (gitStatus === "update_available") {
    return "update_available";
  }

  return activeState === "active" ? "ok" : "unknown";
}

type VersionProbe = { ok: true; value: string } | VersionFailure;
interface VersionFailure {
  ok: false;
  errorCode: ErrorCode;
  errorMessage: string;
}

/**
 * Version commands are read-only and explicitly configured by an administrator.
 * They run under the same C locale and executor bounds as every other check,
 * and never receive the update command.
 */
async function readVersion(
  ctx: ExecContext,
  command: string,
  label: "Installed" | "Latest",
): Promise<VersionProbe> {
  let result: ExecResult;
  try {
    result = await ctx.executor.exec(
      updaterCommand(command),
      updaterExecOptions(ctx, VERSION_MAX_OUTPUT_BYTES),
    );
  } catch (error) {
    const timeout = error instanceof UpdaterError && error.code === "COMMAND_TIMEOUT";
    return {
      ok: false,
      errorCode: timeout ? "COMMAND_TIMEOUT" : "COMMAND_FAILED",
      errorMessage: `${label} version command failed to run`,
    };
  }

  if (result.truncated === true) {
    return {
      ok: false,
      errorCode: "COMMAND_FAILED",
      errorMessage: `${label} version command output was truncated`,
    };
  }
  if (result.code !== 0) {
    return {
      ok: false,
      errorCode: "COMMAND_FAILED",
      errorMessage: `${label} version command failed with exit code ${result.code}`,
    };
  }

  const line = firstNonEmptyLine(result.stdout);
  if (line === null) {
    return {
      ok: false,
      errorCode: "COMMAND_FAILED",
      errorMessage: `${label} version command returned no output`,
    };
  }
  if (line.length > VERSION_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(line)) {
    return {
      ok: false,
      errorCode: "COMMAND_FAILED",
      errorMessage: `${label} version command returned an invalid version`,
    };
  }

  return { ok: true, value: line };
}

function unknownVersion(
  details: Record<string, unknown>,
  installedFailure: VersionFailure | null,
  latestFailure: VersionFailure | null,
  installedValue: string | null = null,
): CheckResult {
  const failure = installedFailure ?? latestFailure;

  return {
    status: "unknown",
    currentVersion: installedValue,
    availableVersion: null,
    updateAvailable: false,
    details: { ...details, installedVersion: installedValue, latestVersion: null },
    errorCode: failure?.errorCode ?? "COMMAND_FAILED",
    errorMessage: failure?.errorMessage ?? "Version check failed",
  };
}

function firstNonEmptyLine(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  return null;
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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

function hasText(value: string | null): value is string {
  return value !== null && value.trim().length > 0;
}

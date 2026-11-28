import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { Service } from "@/lib/domain/service";
import type { GitConfig } from "@/lib/domain/service-config";
import type { CheckResult, ServiceStatus } from "@/lib/domain/types";
import { UpdaterError, errorCodeOf, type ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult, LogSink } from "@/lib/ssh/types";

import { runUpdaterCommand } from "./docker";
import { checkGit, gitCheckDetails } from "./git";
import type { ApplyResult, CommandPreview } from "./types";

export type SystemdService = Extract<Service, { type: "systemd" }>;

export interface SystemdPreviewOptions {
  /** Root hosts run systemctl without `sudo -n`; defaults to false. */
  isRoot?: boolean;
}

interface SystemdShowState {
  activeState: string | null;
  subState: string | null;
  execMainStartTimestamp: string | null;
}

const EMPTY_STATE: SystemdShowState = {
  activeState: null,
  subState: null,
  execMainStartTimestamp: null,
};

/** Narrows a generic service to the systemd variant or fails loudly. */
export function assertSystemdService(service: Service): SystemdService {
  if (service.type !== "systemd") {
    throw new UpdaterError("CONFIG_INVALID", `expected a systemd service, got "${service.type}"`);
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

function requireUnit(value: string): string {
  const unit = typeof value === "string" ? value.trim() : "";
  if (unit === "" || unit.includes("\0")) {
    throw new UpdaterError("CONFIG_INVALID", "systemd unit must be a non-empty value");
  }
  return unit;
}

function showCommand(unit: string): string {
  return `systemctl show --no-pager --property=ActiveState,SubState,ExecMainStartTimestamp ${shellQuote(unit)}`;
}

/** Parses the `Key=Value` properties emitted by `systemctl show`. */
export function parseSystemdShowState(text: string): SystemdShowState {
  const properties = new Map<string, string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    properties.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }

  const value = (key: string): string | null => {
    const property = properties.get(key);
    return property === undefined || property === "" ? null : property;
  };

  return {
    activeState: value("ActiveState"),
    subState: value("SubState"),
    execMainStartTimestamp: value("ExecMainStartTimestamp"),
  };
}

function systemdGitConfig(repoPath: string): GitConfig {
  return {
    repoPath,
    branch: null,
    remote: null,
    buildCommand: null,
    restartCommand: null,
    restartKind: null,
    systemdUnit: null,
    composeProject: null,
  };
}

function errorResult(
  errorMessage: string,
  errorCode: ErrorCode,
  details: Record<string, unknown>,
): CheckResult {
  return {
    status: "error",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    details,
    errorCode,
    errorMessage,
  };
}

/**
 * Checks one systemd unit. The unit state is always read with `systemctl show`;
 * when a repository is attached, update availability comes from the git check,
 * otherwise a configured `updateCommand` makes the result `unknown` because the
 * command is not executed during a check. Without either, the unit is
 * monitoring-only: `ok` when active, `unknown` otherwise.
 */
export async function checkSystemd(
  ctx: ExecContext,
  service: SystemdService,
): Promise<CheckResult> {
  const config = service.config;
  const unit = requireUnit(config.unit);
  const unitDetails = { unit };

  let show: ExecResult;
  try {
    show = await runUpdaterCommand(ctx, showCommand(unit));
  } catch (error) {
    if (ctx.signal.aborted) {
      throw error;
    }
    return errorResult(errorText(error), errorCodeOf(error), { ...unitDetails, ...EMPTY_STATE });
  }

  if (show.code !== 0) {
    return errorResult(
      `systemctl show failed with exit code ${show.code}${failureDetail(show)}`,
      "COMMAND_FAILED",
      { ...unitDetails, ...EMPTY_STATE },
    );
  }

  const state = parseSystemdShowState(show.stdout);
  const details = { ...unitDetails, ...state };

  if (config.repoPath !== null) {
    const repoPath = assertSafeAbsolutePath(config.repoPath, "systemd repoPath");
    const git = await checkGit(ctx, systemdGitConfig(repoPath));

    return {
      status: git.status,
      currentVersion: git.currentVersion,
      availableVersion: git.availableVersion,
      updateAvailable: git.updateAvailable,
      details: { ...details, mode: "git", repoPath, ...gitCheckDetails(git) },
      ...(git.errorCode === undefined ? {} : { errorCode: git.errorCode }),
      ...(git.errorMessage === undefined ? {} : { errorMessage: git.errorMessage }),
    };
  }

  const updateCommand = config.updateCommand?.trim() ?? "";
  if (updateCommand !== "") {
    return {
      status: "unknown",
      currentVersion: null,
      availableVersion: null,
      updateAvailable: false,
      details: { ...details, mode: "update_command", updateCommand },
      errorMessage: "systemd updateCommand is not executed during check",
    };
  }

  const status: ServiceStatus = state.activeState === "active" ? "ok" : "unknown";
  return {
    status,
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    details: { ...details, mode: "monitoring" },
  };
}

/** Builds `[sudo -n] systemctl restart '<unit>'` with a quoted unit. */
export function buildSystemdRestartCommand(unit: string, isRoot = false): string {
  const safeUnit = requireUnit(unit);
  const prefix = isRoot ? "" : "sudo -n ";
  return `${prefix}systemctl restart ${shellQuote(safeUnit)}`;
}

/**
 * Returns the exact commands a systemd update would run: a git dirty check and
 * pull for repository-backed units, or the configured update command, followed
 * by restart and status probes. A unit with neither source is monitor-only and
 * cannot be applied.
 */
export function previewSystemd(
  service: SystemdService,
  options: SystemdPreviewOptions = {},
): CommandPreview[] {
  const config = service.config;
  const unit = requireUnit(config.unit);
  const preview: CommandPreview[] = [];

  if (config.repoPath !== null) {
    const repoPath = assertSafeAbsolutePath(config.repoPath, "systemd repoPath");
    preview.push({
      label: "Check working tree",
      command: `git -C ${shellQuote(repoPath)} status --porcelain=v1`,
    });
    preview.push({
      label: "Pull source",
      command: `git -C ${shellQuote(repoPath)} pull --ff-only`,
    });
  } else {
    const updateCommand = config.updateCommand?.trim() ?? "";
    if (updateCommand === "") {
      throw new UpdaterError(
        "CONFIG_INVALID",
        "systemd service without repoPath or updateCommand cannot be applied",
      );
    }
    if (updateCommand.includes("\0")) {
      throw new UpdaterError("CONFIG_INVALID", "systemd updateCommand must not contain NUL bytes");
    }
    preview.push({ label: "Run update command", command: updateCommand });
  }

  preview.push({
    label: "Restart service",
    command: buildSystemdRestartCommand(unit, options.isRoot ?? false),
  });
  preview.push({
    label: "Check service status",
    command: `systemctl is-active ${shellQuote(unit)}`,
  });
  preview.push({
    label: "Show recent service logs",
    command: `systemctl status --no-pager -n 5 ${shellQuote(unit)}`,
  });

  return preview;
}

/**
 * Placeholder until Task 14 implements the real systemd apply sequence. Rejects
 * with `APPLY_NOT_SUPPORTED` so callers never believe an update ran.
 */
export function applySystemd(
  ctx: ExecContext,
  service: SystemdService,
  log: LogSink,
): Promise<ApplyResult> {
  void ctx;
  void log;
  assertSystemdService(service);
  return Promise.reject(
    new UpdaterError("APPLY_NOT_SUPPORTED", "Systemd apply is not implemented yet"),
  );
}

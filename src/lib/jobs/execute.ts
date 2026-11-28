import {
  APT_APPLY_TIMEOUT_MS,
  APT_CHECK_TIMEOUT_MS,
  applyApt as defaultApplyApt,
  checkApt as defaultCheckApt,
  type AptApplyResult,
  type AptCheckResult,
} from "@/lib/apt";
import type { Database } from "@/lib/db/client";
import type { JobRow } from "@/lib/db/schema";
import { replacePackageUpdates, updatePackageCheckTimes } from "@/lib/db/repositories/packages";
import type { PackageUpdateInput } from "@/lib/db/repositories/packages";
import {
  getServer,
  setServerCheckTimes,
  setServerRebootRequired,
  updateServerStatus,
} from "@/lib/db/repositories/servers";

import type { ServerRow } from "@/lib/db/repositories/servers";
import { getSettings } from "@/lib/db/repositories/settings";
import {
  getService,
  listEnabledServices,
  markServiceApplied,
  updateServiceCheck,
} from "@/lib/db/repositories/services";
import { scanServer as defaultScanServer, persistScanResult } from "@/lib/discovery";
import type { ScanOptions, ScanResult } from "@/lib/discovery";
import type { JobKind } from "@/lib/domain/job";
import type { Settings } from "@/lib/domain/settings";
import type { Service } from "@/lib/domain/service";
import type { CheckResult } from "@/lib/domain/types";
import { errorCodeOf, UpdaterError } from "@/lib/errors";
import { connectServer } from "@/lib/ssh/connection";
import type { ExecContext, LogSink, RemoteExecutor } from "@/lib/ssh/types";
import { strategyFor as defaultStrategyFor } from "@/lib/updaters";
import type { UpdateStrategy } from "@/lib/updaters/types";

/** Hard wall-clock budget for each job kind. */
export const JOB_TIMEOUTS: Record<JobKind, number> = {
  scan: 120_000,
  check: 300_000,
  apply: 1_800_000,
  apt_check: APT_CHECK_TIMEOUT_MS,
  apt_apply: APT_APPLY_TIMEOUT_MS,
};

export type JobConnector = (
  server: ServerRow,
  signal: AbortSignal,
) => Promise<{ executor: RemoteExecutor }>;

export type JobScan = (ctx: ExecContext, options: ScanOptions) => Promise<ScanResult>;

export type JobStrategyFor = (service: Service) => UpdateStrategy;

export type JobAptCheck = (ctx: ExecContext) => Promise<AptCheckResult>;

export type JobAptApply = (ctx: ExecContext) => Promise<AptApplyResult>;

export type JobSettingsSource = Settings | (() => Settings);

/**
 * Everything `executeJob` touches is injectable so worker tests can run without
 * SSH. Real defaults are wired by `createJobDeps`.
 */
export interface JobDeps {
  db: Database;
  connect: JobConnector;
  scanServer: JobScan;
  strategyFor: JobStrategyFor;
  checkApt?: JobAptCheck;
  applyApt?: JobAptApply;
  settings?: JobSettingsSource;
  now?: () => number;
}

export interface ExecuteJobOptions {
  signal?: AbortSignal;
  now?: () => number;
}

export interface CreateJobDepsOptions {
  connect?: JobConnector;
  scanServer?: JobScan;
  strategyFor?: JobStrategyFor;
  checkApt?: JobAptCheck;
  applyApt?: JobAptApply;
  settings?: JobSettingsSource;
  now?: () => number;
  /** Directory holding SSH private keys; defaults to `KEYS_DIR` lazily. */
  keysDir?: string;
}

function defaultConnector(keysDir: string | undefined): JobConnector {
  return async (server, signal) => {
    if (server.hostKeyFingerprint === null) {
      throw new UpdaterError(
        "HOST_KEY_UNCONFIRMED",
        `Server "${server.name}" has no confirmed host key fingerprint`,
      );
    }

    // Load KEYS_DIR lazily so importing the runtime never requires secrets.
    const resolvedKeysDir = keysDir ?? (await import("@/lib/config/env")).loadEnv().keysDir;

    return connectServer(
      {
        host: server.host,
        port: server.port,
        username: server.username,
        keyFile: server.keyFile,
        hostKeyFingerprint: server.hostKeyFingerprint,
      },
      { keysDir: resolvedKeysDir },
      signal,
    );
  };
}

export function createJobDeps(
  db: Database,
  settings: Settings,
  options: CreateJobDepsOptions = {},
): JobDeps {
  return {
    db,
    connect: options.connect ?? defaultConnector(options.keysDir),
    scanServer: options.scanServer ?? defaultScanServer,
    strategyFor: options.strategyFor ?? defaultStrategyFor,
    checkApt: options.checkApt ?? defaultCheckApt,
    applyApt: options.applyApt ?? defaultApplyApt,
    settings: options.settings ?? settings,
    now: options.now ?? Date.now,
  };
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function requireServer(deps: JobDeps, job: JobRow): ServerRow {
  const server = getServer(deps.db, job.serverId);
  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server "${job.serverId}" not found`);
  }
  return server;
}

function jobSettings(deps: JobDeps): Settings {
  if (typeof deps.settings === "function") {
    return deps.settings();
  }
  return deps.settings ?? getSettings(deps.db);
}

function execContext(
  executor: RemoteExecutor,
  log: LogSink,
  signal: AbortSignal,
  kind: JobKind,
): ExecContext {
  return {
    executor,
    isRoot: executor.isRoot,
    // Architecture is detected per strategy (docker info); empty means unknown.
    arch: "",
    log,
    timeoutMs: JOB_TIMEOUTS[kind],
    signal,
  };
}

/**
 * Opens the SSH session and keeps `servers.status` in sync. Connection failures
 * mark the server offline; an abort (cancel/timeout/shutdown) is not a server
 * health signal, so it leaves the stored status alone.
 */
async function connectForJob(
  deps: JobDeps,
  server: ServerRow,
  log: LogSink,
  signal: AbortSignal,
  now: () => number,
): Promise<RemoteExecutor> {
  if (server.hostKeyFingerprint === null) {
    throw new UpdaterError(
      "HOST_KEY_UNCONFIRMED",
      `Server "${server.name}" has no confirmed host key fingerprint`,
    );
  }

  log.info(`Connecting to ${server.username}@${server.host}:${server.port}`);

  try {
    const { executor } = await deps.connect(server, signal);
    updateServerStatus(deps.db, server.id, {
      status: "online",
      lastSeenAt: now(),
      lastError: null,
    });
    log.info("Connected");
    return executor;
  } catch (error) {
    if (!signal.aborted) {
      updateServerStatus(deps.db, server.id, {
        status: "offline",
        lastError: errorText(error),
      });
    }
    throw error;
  }
}

async function executeScan(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
  options: ExecuteJobOptions,
): Promise<void> {
  const now = options.now ?? deps.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  const server = requireServer(deps, job);
  const executor = await connectForJob(deps, server, log, signal, now);

  try {
    log.info(`Scanning ${server.name}`);

    const settings = jobSettings(deps);
    const result = await deps.scanServer(execContext(executor, log, signal, "scan"), {
      scanRoots: settings.scanRoots,
      scanMaxDepth: settings.scanMaxDepth,
    });

    // Discovery warnings are expected on partial hosts, never job failures.
    for (const warning of result.warnings) {
      log.info(`warning: ${warning}`);
    }

    const persisted = persistScanResult(deps.db, server.id, result, now());
    log.info(
      `Scan complete: ${persisted.created} created, ${persisted.updated} updated, ${persisted.missing} missing`,
    );
  } finally {
    executor.close();
  }
}

function failedCheckResult(error: unknown): CheckResult {
  return {
    status: "error",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    details: {},
    errorCode: errorCodeOf(error),
    errorMessage: errorText(error),
  };
}

async function executeCheck(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
  options: ExecuteJobOptions,
): Promise<void> {
  const now = options.now ?? deps.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  const server = requireServer(deps, job);
  let executor: RemoteExecutor | null = null;

  try {
    executor = await connectForJob(deps, server, log, signal, now);

    const services =
      job.serviceId === null
        ? listEnabledServices(deps.db, server.id)
        : [requireService(deps, server.id, job.serviceId)];

    if (services.length === 0) {
      log.info("No enabled services to check");
    }

    for (const service of services) {
      try {
        log.info(`Checking ${service.type} "${service.name}"`);
        const result = await deps
          .strategyFor(service)
          .check(execContext(executor, log, signal, "check"), service);
        updateServiceCheck(deps.db, service.id, result, now());
        log.info(`Check finished for "${service.name}": ${result.status}`);
      } catch (error) {
        // Cancellation and timeouts abort the whole job; a strategy error is
        // recorded on the service and the remaining services are still checked.
        if (signal.aborted) {
          throw error;
        }

        log.info(`Check failed for "${service.name}": ${errorCodeOf(error)}: ${errorText(error)}`);
        updateServiceCheck(deps.db, service.id, failedCheckResult(error), now());
      }
    }
  } finally {
    try {
      executor?.close();
    } finally {
      // The scheduler must not re-queue a check every tick because a host was
      // unreachable: a completed attempt always stamps the check time.
      setServerCheckTimes(deps.db, server.id, { lastCheckAt: now() });
    }
  }
}

function requireService(deps: JobDeps, serverId: string, serviceId: string) {
  const service = getService(deps.db, serviceId);
  if (service.serverId !== serverId) {
    throw new UpdaterError(
      "NOT_FOUND",
      `Service "${serviceId}" does not belong to server "${serverId}"`,
    );
  }
  return service;
}

/**
 * Applies one service update and, on success, stamps `lastAppliedAt` and runs a
 * best-effort re-check in the same job. A failed re-check is logged but never
 * turns a successful apply into a failed job. There is no automatic rollback.
 */
export async function executeApply(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
  options: ExecuteJobOptions = {},
): Promise<void> {
  const now = options.now ?? deps.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  const server = requireServer(deps, job);
  if (job.serviceId === null) {
    throw new UpdaterError("VALIDATION_ERROR", "Apply jobs require a service");
  }
  const service = requireService(deps, server.id, job.serviceId);
  if (service.state !== "enabled") {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Service "${service.name}" must be enabled before applying updates`,
    );
  }

  let executor: RemoteExecutor | null = null;
  try {
    executor = await connectForJob(deps, server, log, signal, now);
    const strategy = deps.strategyFor(service);

    log.info(`Applying updates to ${service.type} "${service.name}"`);
    const result = await strategy.apply(execContext(executor, log, signal, "apply"), service, log);

    if (!result.success) {
      throw new UpdaterError(
        result.errorCode ?? "COMMAND_FAILED",
        result.errorMessage ?? `Apply failed for "${service.name}"`,
      );
    }

    markServiceApplied(deps.db, service.id, now());
    log.info(`Applied updates to "${service.name}"`);

    try {
      const check = await strategy.check(execContext(executor, log, signal, "check"), service);
      updateServiceCheck(deps.db, service.id, check, now());
      log.info(`Post-apply check for "${service.name}": ${check.status}`);
    } catch (error) {
      log.info(
        `Post-apply check failed for "${service.name}": ${errorCodeOf(error)}: ${errorText(error)}`,
      );
    }
  } finally {
    executor?.close();
  }
}

function packageRows(packages: AptCheckResult["packages"]): PackageUpdateInput[] {
  return packages.map((item) => ({
    package: item.package,
    // The schema stores a non-null current version; new packages have none.
    currentVersion: item.currentVersion ?? "",
    newVersion: item.newVersion,
    isSecurity: item.isSecurity,
  }));
}

/** Persists a successful apt check and returns the number of stored updates. */
function persistAptCheck(
  deps: JobDeps,
  serverId: string,
  result: AptCheckResult,
  checkedAt: number,
): number {
  const rows = replacePackageUpdates(deps.db, serverId, packageRows(result.packages), checkedAt);
  setServerRebootRequired(deps.db, serverId, result.rebootRequired);
  return rows.length;
}

/**
 * Runs a full apt check and records its result. The scheduler-facing
 * `lastAptCheckAt` is stamped in `finally` even when the check fails, so a
 * broken host is not re-queued on every scheduler tick. The package snapshot
 * and `packagesCheckedAt` only advance on a successful check.
 */
async function executeAptCheck(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
  options: ExecuteJobOptions,
): Promise<void> {
  const now = options.now ?? deps.now ?? Date.now;
  const checkedAt = now();
  const signal = options.signal ?? new AbortController().signal;
  const server = requireServer(deps, job);
  let executor: RemoteExecutor | null = null;
  let packagesChecked = false;

  try {
    executor = await connectForJob(deps, server, log, signal, now);
    log.info(`Checking APT updates on ${server.name}`);

    const result = await (deps.checkApt ?? defaultCheckApt)(
      execContext(executor, log, signal, "apt_check"),
    );

    if (result.errorCode !== undefined) {
      log.info(`APT check failed: ${result.errorCode}: ${result.errorMessage ?? "unknown error"}`);
      throw new UpdaterError(result.errorCode, result.errorMessage ?? "APT check failed");
    }

    const count = persistAptCheck(deps, server.id, result, checkedAt);
    packagesChecked = true;
    log.info(
      `APT check complete: ${count} update(s) available${result.rebootRequired ? ", reboot required" : ""}`,
    );
  } finally {
    try {
      executor?.close();
    } finally {
      updatePackageCheckTimes(deps.db, server.id, {
        lastAptCheckAt: checkedAt,
        ...(packagesChecked ? { packagesCheckedAt: checkedAt } : {}),
      });
    }
  }
}

/**
 * Applies apt upgrades and then performs a best-effort recheck in the same job.
 * A failed recheck is logged but never turns a successful upgrade into a failed
 * job. There is no automatic rollback or reboot.
 */
async function executeAptApply(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
  options: ExecuteJobOptions,
): Promise<void> {
  const now = options.now ?? deps.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  const server = requireServer(deps, job);
  let executor: RemoteExecutor | null = null;

  try {
    executor = await connectForJob(deps, server, log, signal, now);
    log.info(`Applying APT updates on ${server.name}`);

    const result = await (deps.applyApt ?? defaultApplyApt)(
      execContext(executor, log, signal, "apt_apply"),
    );

    if (!result.success) {
      throw new UpdaterError(
        result.errorCode ?? "APT_FAILED",
        result.errorMessage ?? "APT apply failed",
      );
    }

    log.info("APT upgrades applied");

    try {
      // The recheck uses the same 3600 s apt budget as the apply job.
      const checkContext = execContext(executor, log, signal, "apt_check");
      const check = await (deps.checkApt ?? defaultCheckApt)(checkContext);

      if (check.errorCode !== undefined) {
        log.info(
          `Post-apply APT check failed: ${check.errorCode}: ${check.errorMessage ?? "unknown error"}`,
        );
      } else {
        const checkedAt = now();
        const count = persistAptCheck(deps, server.id, check, checkedAt);
        updatePackageCheckTimes(deps.db, server.id, {
          packagesCheckedAt: checkedAt,
          lastAptCheckAt: checkedAt,
        });
        log.info(
          `Post-apply APT check complete: ${count} update(s) remaining${check.rebootRequired ? ", reboot required" : ""}`,
        );
      }
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      log.info(`Post-apply APT check failed: ${errorCodeOf(error)}: ${errorText(error)}`);
    }
  } finally {
    executor?.close();
  }
}

/**
 * Runs one claimed job. The worker owns status transitions and log lifecycle;
 * this function either resolves after a successful attempt or throws the error
 * that should fail the job.
 */
export async function executeJob(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
  options: ExecuteJobOptions = {},
): Promise<void> {
  switch (job.kind) {
    case "scan":
      await executeScan(deps, job, log, options);
      return;
    case "check":
      await executeCheck(deps, job, log, options);
      return;
    case "apply":
      await executeApply(deps, job, log, options);
      return;
    case "apt_check":
      await executeAptCheck(deps, job, log, options);
      return;
    case "apt_apply":
      await executeAptApply(deps, job, log, options);
      return;
    default:
      throw new UpdaterError("INTERNAL", `Unknown job kind "${String(job.kind)}"`);
  }
}

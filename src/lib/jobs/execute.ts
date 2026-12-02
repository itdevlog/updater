import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { applyApt, checkApt } from "@/lib/apt";
import type { Database } from "@/lib/db/client";
import type { JobRow, ServerRow } from "@/lib/db/schema";
import { jobs } from "@/lib/db/schema";
import { replacePackageUpdates } from "@/lib/db/repositories/packages";
import {
  getServer,
  setServerCheckTimes,
  updateServer,
  updateServerStatus,
} from "@/lib/db/repositories/servers";
import {
  getService,
  getServiceRow,
  listEnabledServices,
  markServiceApplied,
  updateServiceCheck,
} from "@/lib/db/repositories/services";
import { setJobResult } from "@/lib/db/repositories/jobs";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import {
  parseJobPayload,
  type ApplyJobPayload,
  type JobItemStatus,
  type JobResult,
  type JobResultCounts,
  type JobResultItem,
} from "@/lib/domain/job";
import type { Settings } from "@/lib/domain/settings";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import { hydrateService, type Service } from "@/lib/domain/service";
import type { CheckResult } from "@/lib/domain/types";
import { scanResultJobResult, persistScanResult } from "@/lib/discovery/persist";
import type { ScanResult } from "@/lib/discovery/types";
import { UpdaterError } from "@/lib/errors";
import { requireConfirmedFingerprint } from "@/lib/servers/api";
import type { ExecContext, LogSink, RemoteExecutor } from "@/lib/ssh/types";
import type { ApplyResult } from "@/lib/updaters/types";
import type { UpdateStrategy } from "@/lib/updaters/types";

export type JobConnect = (server: ServerRow, signal: AbortSignal) => Promise<RemoteExecutor>;
export type JobScanServer = (
  ctx: ExecContext,
  options: { scanRoots: string[]; scanMaxDepth: number },
) => Promise<ScanResult>;
export type JobStrategyFor = (service: Service) => UpdateStrategy;

export interface JobDeps {
  db: Database;
  connect: JobConnect;
  scanServer: JobScanServer;
  strategyFor: JobStrategyFor;
  /** Per-execution signal supplied by the worker; not part of the persisted job. */
  signal?: AbortSignal;
  now?: () => number;
  timeoutMs?: number;
  arch?: string;
  settings?: Pick<Settings, "scanRoots" | "scanMaxDepth">;
}

export const JOB_TIMEOUTS_MS = {
  scan: 120_000,
  check: 300_000,
  apply: 1_800_000,
  apt_check: 3_600_000,
  apt_apply: 3_600_000,
} as const;

/**
 * Executes one claimed job. All persistence transitions stay in the repository
 * layer; this function only performs the remote work and returns the structured
 * result that the worker writes through `finishJob`.
 */
export async function executeJob(
  deps: JobDeps,
  job: JobRow,
  log: LogSink,
): Promise<JobResult | undefined> {
  const db = deps.db;
  const now = deps.now ?? (() => Date.now());
  const signal = deps.signal ?? new AbortController().signal;
  const timeoutMs =
    deps.timeoutMs ??
    JOB_TIMEOUTS_MS[job.kind as keyof typeof JOB_TIMEOUTS_MS] ??
    JOB_TIMEOUTS_MS.check;

  const server = getServer(db, job.serverId);
  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${job.serverId} not found`);
  }

  if (job.kind === "scan") {
    return executeScan(deps, server, job, log, signal, timeoutMs, now);
  }

  if (job.kind === "apt_check") {
    return executeAptCheck(deps, server, job, log, signal, timeoutMs, now);
  }

  if (job.kind === "apt_apply") {
    return executeAptApply(deps, job, log);
  }

  if (job.kind === "apply") {
    return executeApply(deps, job, log);
  }

  if (job.serviceId !== null && job.serviceId !== undefined) {
    return executeSingleCheck(deps, server, job, log, signal, timeoutMs, now);
  }

  return executeServerWideCheck(deps, server, job, log, signal, timeoutMs, now);
}

async function executeScan(
  deps: JobDeps,
  server: ServerRow,
  job: JobRow,
  log: LogSink,
  signal: AbortSignal,
  timeoutMs: number,
  now: () => number,
): Promise<JobResult> {
  const executor = await connectConfirmed(deps, server, signal, now);
  const ctx = await buildContext(deps, executor, log, signal, timeoutMs);

  try {
    throwIfAborted(signal);
    const settings = deps.settings ?? DEFAULT_SETTINGS;
    const result = await deps.scanServer(ctx, {
      scanRoots: settings.scanRoots,
      scanMaxDepth: settings.scanMaxDepth,
    });
    throwIfAborted(signal);

    const counts = persistScanResult(deps.db, server.id, result, now());

    return {
      ...scanResultJobResult(result),
      counts: { ...counts },
    };
  } finally {
    executor.close();
  }
}

/**
 * Runs one complete apt availability snapshot. `lastAptCheckAt` records every
 * attempt in `finally`; `packagesCheckedAt`, `rebootRequired` and the stored
 * package rows change only after all commands of the snapshot succeed.
 */
async function executeAptCheck(
  deps: JobDeps,
  server: ServerRow,
  job: JobRow,
  log: LogSink,
  signal: AbortSignal,
  timeoutMs: number,
  now: () => number,
): Promise<JobResult> {
  let executor: RemoteExecutor | undefined;
  let completedAt: number | undefined;
  let hadError = false;

  try {
    throwIfAborted(signal);
    executor = await connectConfirmed(deps, server, signal, now);
    const ctx = await buildContext(deps, executor, log, signal, timeoutMs);
    throwIfAborted(signal);

    const result = await checkApt(ctx);
    throwIfAborted(signal);

    if (result.errorCode !== undefined) {
      throw new UpdaterError(result.errorCode, result.errorMessage ?? "APT check failed");
    }

    const checkedAt = now();
    replacePackageUpdates(deps.db, server.id, result.packages, checkedAt);
    updateServer(deps.db, server.id, {
      packagesCheckedAt: checkedAt,
      rebootRequired: result.rebootRequired,
    });
    // Equality between the attempt and success timestamps is the persisted
    // success marker used by the scheduler. A failure only advances the attempt.
    completedAt = checkedAt;

    return {
      packages: result.packages,
      rebootRequired: result.rebootRequired,
      packagesCheckedAt: checkedAt,
      counts: {
        total: result.packages.length,
        security: result.packages.filter((entry) => entry.isSecurity).length,
        succeeded: result.packages.length,
        failed: 0,
        skipped: 0,
      },
    };
  } catch (error) {
    hadError = true;
    throw error;
  } finally {
    executor?.close();
    const finishedAt = now();
    // An attempt timestamp is independent of the snapshot's success. Completion
    // and the error marker are only written for a non-cancelled finished attempt.
    setServerCheckTimes(
      deps.db,
      server.id,
      {
        lastAptCheckAt: completedAt ?? finishedAt,
        ...(signal.aborted
          ? {}
          : {
              lastAptCompletedAt: finishedAt,
              lastAptErrorAt: hadError ? finishedAt : null,
            }),
      },
      finishedAt,
    );
  }
}

/**
 * Executes one immutable apt apply payload exactly once. There is no reconnect
 * or retry; a failed or disconnected apply keeps its primary failure even when
 * the best-effort recheck succeeds.
 */
async function executeAptApply(deps: JobDeps, job: JobRow, log: LogSink): Promise<JobResult> {
  const now = deps.now ?? (() => Date.now());
  const signal = deps.signal ?? new AbortController().signal;
  const timeoutMs = deps.timeoutMs ?? JOB_TIMEOUTS_MS.apt_apply;
  throwIfAborted(signal);

  const server = getServer(deps.db, job.serverId);
  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${job.serverId} not found`);
  }

  const payload = requireAptApplyPayload(job);
  if (payload.commandPlanHash !== hashCommandPlan(payload.commandPlan)) {
    throw previewStale("APT apply payload command plan hash is inconsistent");
  }
  if (payload.commandPlan.steps.length === 0) {
    throw new UpdaterError("APPLY_NOT_SUPPORTED", "The APT apply plan is empty");
  }
  if (hasConflictingServerJob(deps.db, job)) {
    throw previewStale("Another active job conflicts with this APT apply");
  }

  // Fail closed before authentication: an unconfirmed host key gets no SSH
  // authentication attempt and no remote command.
  requireConfirmedFingerprint(server);

  const executor = await connectConfirmed(deps, server, signal, now);
  const ctx = await buildContext(deps, executor, log, signal, timeoutMs);

  let primary: ApplyResult;
  let recheck: JobResult["recheck"];

  try {
    throwIfAborted(signal);
    primary = await applyApt(ctx, payload.commandPlan);
    recheck =
      primary.remoteChange === "none"
        ? undefined
        : await recheckAptAfterApply(deps, ctx, server.id, now);
  } finally {
    executor.close();
  }

  const result: JobResult = {
    remoteChange: primary.remoteChange,
    ...(primary.success
      ? {}
      : {
          phase: primary.phase === "complete" ? undefined : primary.phase,
          errorCode: primary.errorCode,
        }),
    ...(recheck === undefined ? {} : { recheck }),
  };

  if (primary.success) {
    return result;
  }

  setJobResult(deps.db, job.id, result);
  throw new UpdaterError(
    primary.errorCode ?? "APT_FAILED",
    `APT apply failed during ${primary.phase}`,
  );
}

function requireAptApplyPayload(job: JobRow) {
  const payload = parseJobPayload("apt_apply", job.payload);
  if (payload === null || payload.kind !== "apt_apply") {
    throw new UpdaterError("VALIDATION_ERROR", "APT apply job has no valid payload");
  }

  return payload;
}

function hasConflictingServerJob(db: Database, job: JobRow): boolean {
  return (
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.serverId, job.serverId),
          ne(jobs.id, job.id),
          inArray(jobs.status, ["queued", "running"]),
        ),
      )
      .get() !== undefined
  );
}

async function recheckAptAfterApply(
  deps: JobDeps,
  ctx: ExecContext,
  serverId: string,
  now: () => number,
): Promise<NonNullable<JobResult["recheck"]>> {
  try {
    const result = await checkApt(ctx);

    if (result.errorCode !== undefined) {
      return {
        performed: true,
        ok: false,
        errorCode: result.errorCode,
        ...(result.errorMessage === undefined ? {} : { errorMessage: result.errorMessage }),
      };
    }

    const checkedAt = now();
    replacePackageUpdates(deps.db, serverId, result.packages, checkedAt);
    updateServer(deps.db, serverId, {
      packagesCheckedAt: checkedAt,
      rebootRequired: result.rebootRequired,
      lastAptCheckAt: checkedAt,
    });

    return { performed: true, ok: true };
  } catch (error) {
    return {
      performed: true,
      ok: false,
      errorCode: error instanceof UpdaterError ? error.code : "APT_FAILED",
      errorMessage: errorMessage(error),
    };
  }
}

/**
 * Executes one immutable apply payload. Every stale-preview and host-key
 * precondition is checked before connecting; only the confirmed SSH path is
 * used and the payload plan is executed exactly once without retry.
 */
export async function executeApply(deps: JobDeps, job: JobRow, log: LogSink): Promise<JobResult> {
  const now = deps.now ?? (() => Date.now());
  const signal = deps.signal ?? new AbortController().signal;
  const timeoutMs = deps.timeoutMs ?? JOB_TIMEOUTS_MS.apply;
  throwIfAborted(signal);

  const server = getServer(deps.db, job.serverId);
  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${job.serverId} not found`);
  }

  const payload = requireApplyPayload(job);
  const service = verifyApplySnapshot(deps, server, job, payload);
  const currentServer = getServer(deps.db, server.id);
  if (currentServer === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${server.id} not found`);
  }

  if (service.type === "container") {
    throw new UpdaterError(
      "APPLY_NOT_SUPPORTED",
      "Standalone container updates are read-only and cannot be applied",
    );
  }
  if (hasConflictingActiveJob(deps.db, job)) {
    throw previewStale("Another active job conflicts with this apply");
  }

  // Fail closed before authentication: an unconfirmed host key gets no SSH
  // authentication attempt and no remote command.
  requireConfirmedFingerprint(currentServer);

  const executor = await connectConfirmed(deps, currentServer, signal, now);
  const ctx = await buildContext(deps, executor, log, signal, timeoutMs);

  let primary: ApplyResult;
  let recheck: JobResult["recheck"];
  let recheckResult: CheckResult | undefined;

  try {
    throwIfAborted(signal);
    primary = await deps.strategyFor(service).apply(ctx, service, log, payload.commandPlan);
    const outcome =
      primary.remoteChange === "none" ? undefined : await recheckAfterApply(deps, ctx, service);
    recheck = outcome?.summary;
    recheckResult = outcome?.check;
  } finally {
    executor.close();
  }

  const result: JobResult = {
    remoteChange: primary.remoteChange,
    ...(primary.success
      ? {}
      : {
          phase: primary.phase === "complete" ? undefined : primary.phase,
          errorCode: primary.errorCode,
        }),
    ...(recheck === undefined ? {} : { recheck }),
  };

  if (primary.success) {
    if (recheckResult !== undefined) {
      updateServiceCheck(deps.db, service.id, recheckResult, now());
    }
    markServiceApplied(deps.db, service.id, now());
    return result;
  }

  // The worker writes the terminal failed row from the thrown error. Persist
  // the structured outcome first so the phase/remoteChange/recheck survive.
  setJobResult(deps.db, job.id, result);
  throw new UpdaterError(
    primary.errorCode ?? "COMMAND_FAILED",
    `Apply failed during ${primary.phase}`,
  );
}

function requireApplyPayload(job: JobRow): ApplyJobPayload {
  const payload = parseJobPayload("apply", job.payload);
  if (payload === null || payload.kind !== "apply") {
    throw new UpdaterError("VALIDATION_ERROR", "Apply job has no valid payload");
  }

  return payload;
}

function verifyApplySnapshot(
  deps: JobDeps,
  server: ServerRow,
  job: JobRow,
  payload: ApplyJobPayload,
): Service {
  if (job.serviceId === null || job.serviceId === undefined) {
    throw previewStale("Apply job has no service");
  }

  const row = getServiceRow(deps.db, job.serviceId);
  if (row === undefined || row.serverId !== server.id) {
    throw previewStale("Service no longer exists on this server");
  }
  if (row.state !== "enabled") {
    throw previewStale("Service is no longer enabled");
  }
  if (row.updatedAt !== payload.serviceUpdatedAt) {
    throw previewStale("Service configuration changed after the preview");
  }

  let service: Service;
  try {
    service = hydrateService(row);
  } catch {
    throw previewStale("Service configuration can no longer be read");
  }

  if (!isDeepStrictEqual(service.config, payload.configSnapshot)) {
    throw previewStale("Service configuration does not match the preview snapshot");
  }
  if (payload.commandPlanHash !== hashCommandPlan(payload.commandPlan)) {
    throw previewStale("Apply payload command plan hash is inconsistent");
  }

  let currentPlan;
  try {
    currentPlan = deps.strategyFor(service).buildPlan(service);
  } catch {
    throw previewStale("The service no longer has an applicable command plan");
  }

  if (
    hashCommandPlan(currentPlan) !== payload.commandPlanHash ||
    !isDeepStrictEqual(currentPlan, payload.commandPlan)
  ) {
    throw previewStale("The current command plan differs from the preview");
  }

  return service;
}

function hasConflictingActiveJob(db: Database, job: JobRow): boolean {
  const serviceId = job.serviceId;
  if (serviceId === null) {
    return false;
  }

  return (
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.serverId, job.serverId),
          ne(jobs.id, job.id),
          inArray(jobs.status, ["queued", "running"]),
          or(
            eq(jobs.serviceId, serviceId),
            eq(jobs.kind, "scan"),
            eq(jobs.kind, "apt_check"),
            eq(jobs.kind, "apt_apply"),
            and(eq(jobs.kind, "check"), isNull(jobs.serviceId)),
          ),
        ),
      )
      .get() !== undefined
  );
}

async function recheckAfterApply(
  deps: JobDeps,
  ctx: ExecContext,
  service: Service,
): Promise<{ summary: NonNullable<JobResult["recheck"]>; check?: CheckResult }> {
  try {
    const result = await deps.strategyFor(service).check(ctx, service);
    const summary: NonNullable<JobResult["recheck"]> = {
      performed: true,
      ok: result.status !== "error" && result.errorCode === undefined,
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
      ...(result.errorMessage === undefined ? {} : { errorMessage: result.errorMessage }),
    };

    return {
      summary,
      ...(summary.ok ? { check: result } : {}),
    };
  } catch (error) {
    return {
      summary: {
        performed: true,
        ok: false,
        errorCode: error instanceof UpdaterError ? error.code : "COMMAND_FAILED",
        errorMessage: errorMessage(error),
      },
    };
  }
}

function previewStale(message: string): UpdaterError {
  return new UpdaterError("PREVIEW_STALE", message);
}

async function executeServerWideCheck(
  deps: JobDeps,
  server: ServerRow,
  job: JobRow,
  log: LogSink,
  signal: AbortSignal,
  timeoutMs: number,
  now: () => number,
): Promise<JobResult> {
  let fullySuccessful = false;
  let hadError = false;

  try {
    const executor = await connectConfirmed(deps, server, signal, now);
    const ctx = await buildContext(deps, executor, log, signal, timeoutMs);

    try {
      const services = listEnabledServices(deps.db, server.id);
      const items: JobResultItem[] = [];

      for (const service of services) {
        throwIfAborted(signal);
        items.push(await checkServiceItem(deps, ctx, service, now()));
      }

      hadError = items.some((item) => item.status === "error" || item.status === "failed");
      fullySuccessful =
        !signal.aborted &&
        items.every((item) => item.status === "ok" || item.status === "update_available");

      return checkResult(items, !fullySuccessful);
    } finally {
      executor.close();
    }
  } catch (error) {
    hadError = true;
    throw error;
  } finally {
    const finishedAt = now();
    setServerCheckTimes(
      deps.db,
      server.id,
      {
        lastCheckAt: finishedAt,
        ...(signal.aborted
          ? {}
          : {
              lastCheckCompletedAt: finishedAt,
              lastCheckErrorAt: hadError ? finishedAt : null,
            }),
        ...(fullySuccessful ? { lastSuccessfulCheckAt: finishedAt } : {}),
      },
      finishedAt,
    );
  }
}

async function executeSingleCheck(
  deps: JobDeps,
  server: ServerRow,
  job: JobRow,
  log: LogSink,
  signal: AbortSignal,
  timeoutMs: number,
  now: () => number,
): Promise<JobResult> {
  const serviceId = job.serviceId as string;
  const service = getService(deps.db, serviceId);
  if (service.serverId !== server.id) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `Service ${serviceId} belongs to server ${service.serverId}, not ${server.id}`,
    );
  }

  const executor = await connectConfirmed(deps, server, signal, now);
  const ctx = await buildContext(deps, executor, log, signal, timeoutMs);

  try {
    throwIfAborted(signal);
    const item = await checkServiceItem(deps, ctx, service, now());
    return checkResult(
      [item],
      item.status === "error" || item.status === "failed" || item.status === "unknown",
    );
  } finally {
    executor.close();
  }
}

async function checkServiceItem(
  deps: JobDeps,
  ctx: ExecContext,
  service: Service,
  checkedAt: number,
): Promise<JobResultItem> {
  try {
    const result = await deps.strategyFor(service).check(ctx, service);
    updateServiceCheck(deps.db, service.id, result, checkedAt);

    return {
      serviceId: service.id,
      status: result.status as JobItemStatus,
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
      ...(result.errorMessage === undefined ? {} : { errorMessage: result.errorMessage }),
    };
  } catch (error) {
    const code = error instanceof UpdaterError ? error.code : "INTERNAL";
    const message = errorMessage(error);

    // A single broken service must not prevent the other enabled services from
    // being checked; its failure is part of the structured summary.
    try {
      updateServiceCheck(deps.db, service.id, errorCheck(code, message), checkedAt);
    } catch {
      // The per-item result remains authoritative even if persistence failed.
    }

    return {
      serviceId: service.id,
      status: "error",
      errorCode: code,
      errorMessage: message,
    };
  }
}

function checkResult(items: JobResultItem[], partial: boolean): JobResult {
  const counts: JobResultCounts = {
    total: items.length,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    ok: 0,
    update_available: 0,
    unknown: 0,
    error: 0,
  };

  for (const item of items) {
    if (item.status === "ok") {
      counts.ok = (counts.ok ?? 0) + 1;
      counts.succeeded = (counts.succeeded ?? 0) + 1;
    } else if (item.status === "update_available") {
      counts.update_available = (counts.update_available ?? 0) + 1;
      counts.succeeded = (counts.succeeded ?? 0) + 1;
    } else if (item.status === "unknown") {
      counts.unknown = (counts.unknown ?? 0) + 1;
    } else {
      counts.failed = (counts.failed ?? 0) + 1;
      counts.error = (counts.error ?? 0) + 1;
    }
  }

  return {
    partial,
    items,
    counts,
    warnings: items
      .filter((item) => item.status === "error" || item.status === "failed")
      .map((item) => `${item.serviceId}: ${item.errorMessage ?? item.errorCode ?? "failed"}`),
  };
}

async function connectConfirmed(
  deps: JobDeps,
  server: ServerRow,
  signal: AbortSignal,
  now: () => number,
): Promise<RemoteExecutor> {
  throwIfAborted(signal);
  // Fail closed before any authentication attempt or remote command.
  requireConfirmedFingerprint(server);

  let executor: RemoteExecutor;
  try {
    executor = await deps.connect(server, signal);
  } catch (error) {
    updateServerStatus(deps.db, server.id, {
      status: "offline",
      lastError: errorMessage(error),
    });
    throw error;
  }

  updateServerStatus(deps.db, server.id, {
    status: "online",
    lastSeenAt: now(),
    lastError: null,
  });

  return executor;
}

async function buildContext(
  deps: JobDeps,
  executor: RemoteExecutor,
  log: LogSink,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ExecContext> {
  return {
    executor,
    isRoot: executor.isRoot,
    arch: deps.arch ?? (await resolveArch(executor, signal, timeoutMs)),
    log,
    timeoutMs,
    signal,
  };
}

async function resolveArch(
  executor: RemoteExecutor,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  try {
    const result = await executor.exec("uname -m", {
      timeoutMs: Math.min(10_000, timeoutMs),
      signal,
    });
    const arch = result.stdout.trim();

    return result.code === 0 && arch.length > 0 ? arch : "unknown";
  } catch {
    return "unknown";
  }
}

function errorCheck(code: CheckResult["errorCode"], message: string): CheckResult {
  return {
    status: "error",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    details: {},
    ...(code === undefined ? {} : { errorCode: code }),
    errorMessage: message,
  };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new UpdaterError("COMMAND_FAILED", "Job was aborted");
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

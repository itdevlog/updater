import type { Database } from "@/lib/db/client";
import { listServers, type ServerRow } from "@/lib/db/repositories/servers";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import type { Settings } from "@/lib/domain/settings";
import type { JobKind } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";

/** One minute keeps due checks responsive without turning ticks into job spam. */
export const SCHEDULER_TICK_MS = 60_000;
/** A failed scheduled attempt is retried after fifteen minutes. */
export const RETRY_DELAY_MS = 15 * 60_000;

const HOUR_MS = 60 * 60 * 1000;
/** Deterministic load spreading keeps every process on the same schedule. */
const MAX_JITTER_RATIO = 0.1;

export type SchedulerJobKind = "check" | "apt_check";

export interface DueServer {
  serverId: string;
  kind: SchedulerJobKind;
}

export interface SchedulerDeps {
  db: Database;
  settings: Settings | (() => Settings);
  now?: () => number;
  intervalMs?: number;
}

/**
 * Deterministic positive jitter derived from the server id and job kind. It is
 * stable across restarts and processes and is bounded by 10% of the interval.
 */
export function schedulerJitterMs(
  serverId: string,
  kind: SchedulerJobKind,
  intervalMs: number,
): number {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    return 0;
  }

  const maximum = Math.max(0, Math.floor(intervalMs * MAX_JITTER_RATIO));

  return hash32(`${serverId}:${kind}`) % (maximum + 1);
}

/**
 * Returns the read-only jobs that are due at `now`. Only attempt timestamps
 * drive retries; a failed attempt retries in fifteen minutes, while a
 * successful attempt waits for the configured interval plus deterministic
 * jitter. Manual attempts update the same timestamps and therefore move the
 * next scheduled run as well.
 */
export function computeDueServers(db: Database, now: number, settings: Settings): DueServer[] {
  const intervalMs = settings.checkIntervalHours * HOUR_MS;
  const due: DueServer[] = [];

  for (const server of listServers(db)) {
    if (isServerCheckDue(server, now, intervalMs)) {
      due.push({ serverId: server.id, kind: "check" });
    }
    if (server.aptAvailable && isAptCheckDue(server, now, intervalMs)) {
      due.push({ serverId: server.id, kind: "apt_check" });
    }
  }

  return due;
}

/**
 * Starts the in-process scheduler. Ticks never overlap and equivalent active
 * jobs are skipped by the central enqueue deduplication. Only read-only checks
 * are ever created; automatic apply is not part of the scheduler.
 */
export function startScheduler(deps: SchedulerDeps): () => void {
  const now = deps.now ?? (() => Date.now());
  const readSettings =
    typeof deps.settings === "function" ? deps.settings : () => deps.settings as Settings;
  const intervalMs = deps.intervalMs ?? SCHEDULER_TICK_MS;
  assertPositiveInterval(intervalMs);
  let stopped = false;
  let running = false;

  const tick = (): void => {
    if (stopped || running) {
      return;
    }
    running = true;

    try {
      for (const due of computeDueServers(deps.db, now(), readSettings())) {
        try {
          enqueueJob(deps.db, {
            kind: due.kind,
            serverId: due.serverId,
            createdBy: "scheduler",
          });
        } catch (error) {
          // A server can disappear between the due query and the enqueue. The
          // next tick will observe the new state instead of crashing the timer.
          getLogger().error(
            { event: "scheduler.enqueue_failed", kind: due.kind, error: errorMessage(error) },
            "scheduler enqueue failed",
          );
        }
      }
    } catch (error) {
      // A transient database or settings failure must not kill the timer. The
      // next tick retries; central enqueue dedup prevents duplicate jobs.
      getLogger().error(
        { event: "scheduler.tick_failed", error: errorMessage(error) },
        "scheduler tick failed",
      );
    } finally {
      running = false;
    }
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

function isServerCheckDue(server: ServerRow, now: number, intervalMs: number): boolean {
  const attemptAt = server.lastCheckAt;

  if (attemptAt === null) {
    return true;
  }

  if (isCompletedWithoutError(attemptAt, server.lastCheckCompletedAt, server.lastCheckErrorAt)) {
    return (
      now >=
      server.lastCheckCompletedAt + intervalMs + schedulerJitterMs(server.id, "check", intervalMs)
    );
  }

  // Legacy rows and interrupted/cancelled attempts have no completion marker.
  const successAt = server.lastSuccessfulCheckAt;
  if (isSuccessfulAttempt(attemptAt, successAt) && successAt !== null) {
    return now >= successAt + intervalMs + schedulerJitterMs(server.id, "check", intervalMs);
  }

  return now >= attemptAt + RETRY_DELAY_MS;
}

function isAptCheckDue(server: ServerRow, now: number, intervalMs: number): boolean {
  const attemptAt = server.lastAptCheckAt;

  if (attemptAt === null) {
    return true;
  }

  if (isCompletedWithoutError(attemptAt, server.lastAptCompletedAt, server.lastAptErrorAt)) {
    return (
      now >=
      server.lastAptCompletedAt + intervalMs + schedulerJitterMs(server.id, "apt_check", intervalMs)
    );
  }

  const successAt = server.packagesCheckedAt;
  if (isSuccessfulAttempt(attemptAt, successAt) && successAt !== null) {
    return now >= successAt + intervalMs + schedulerJitterMs(server.id, "apt_check", intervalMs);
  }

  return now >= attemptAt + RETRY_DELAY_MS;
}

function isCompletedWithoutError(
  attemptAt: number,
  completedAt: number | null,
  errorAt: number | null,
): completedAt is number {
  return (
    completedAt !== null && completedAt >= attemptAt && (errorAt === null || errorAt < completedAt)
  );
}

/**
 * Legacy success and attempt timestamps were written to the same value, so
 * equality means success and a newer attempt than the last success is failure.
 */
function isSuccessfulAttempt(attemptAt: number, successAt: number | null): boolean {
  return successAt !== null && successAt >= attemptAt;
}

function assertPositiveInterval(intervalMs: number): void {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new UpdaterError("CONFIG_INVALID", "Scheduler intervalMs must be a positive integer");
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hash32(value: string): number {
  let hash = 0x811c9dc5;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return hash >>> 0;
}

export function isSchedulerJobKind(kind: JobKind): kind is SchedulerJobKind {
  return kind === "check" || kind === "apt_check";
}

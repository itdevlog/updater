import type { Database } from "@/lib/db/client";
import { deleteServiceChecksBefore } from "@/lib/db/repositories/checks";
import { deleteJobLogsBefore, deleteJobsBefore } from "@/lib/db/repositories/logs";
import type { Settings } from "@/lib/domain/settings";
import { UpdaterError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";

export const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionResult {
  logs: number;
  jobs: number;
  checks: number;
}

export interface RetentionDeps {
  db: Database;
  settings: Settings | (() => Settings);
  now?: () => number;
  intervalMs?: number;
}

/**
 * Deletes expired history in bounded, short transactions. Logs are removed
 * before jobs so their own retention window is honoured; active jobs and their
 * logs are excluded by the repositories. Log, job, and check retention windows
 * are independent settings.
 */
export function runRetention(db: Database, now: number, settings: Settings): RetentionResult {
  const logs = deleteJobLogsBefore(db, now - settings.jobLogRetentionDays * DAY_MS);
  const jobs = deleteJobsBefore(db, now - settings.jobRetentionDays * DAY_MS);
  const checks = deleteServiceChecksBefore(db, now - settings.checkRetentionDays * DAY_MS);

  return { logs, jobs, checks };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs retention once at startup and then once per day. Overlapping runs are
 * skipped so a slow delete never stacks another pass on top of itself.
 */
export function startRetention(deps: RetentionDeps): () => void {
  const now = deps.now ?? (() => Date.now());
  const readSettings =
    typeof deps.settings === "function" ? deps.settings : () => deps.settings as Settings;
  const intervalMs = deps.intervalMs ?? RETENTION_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new UpdaterError("CONFIG_INVALID", "Retention intervalMs must be a positive integer");
  }
  let stopped = false;
  let running = false;

  const run = (): void => {
    if (stopped || running) {
      return;
    }
    running = true;

    try {
      runRetention(deps.db, now(), readSettings());
    } catch (error) {
      // A transient database or settings failure must not kill the timer. The
      // next run retries with bounded batches.
      getLogger().error(
        { event: "retention.pass_failed", error: errorMessage(error) },
        "retention pass failed",
      );
    } finally {
      running = false;
    }
  };

  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

import type { Database } from "@/lib/db/client";
import { deleteServiceChecksBefore } from "@/lib/db/repositories/checks";
import { deleteJobLogsBefore, deleteJobsBefore } from "@/lib/db/repositories/logs";
import { getSettings } from "@/lib/db/repositories/settings";
import type { Settings } from "@/lib/domain/settings";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Retention runs at startup and then once a day. */
export const RETENTION_INTERVAL_MS = DAY_MS;

export interface RetentionResult {
  logs: number;
  jobs: number;
  checks: number;
}

export interface RetentionOptions {
  db: Database;
  /**
   * A function is re-evaluated on every run so settings changes apply without
   * a restart. Defaults to reading the persisted settings from the database.
   */
  settings?: Settings | (() => Settings);
  intervalMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

function resolveSettings(db: Database, source: RetentionOptions["settings"]): Settings {
  if (typeof source === "function") {
    return source();
  }
  return source ?? getSettings(db);
}

/**
 * Deletes expired data and returns how many rows of each kind were removed.
 *
 * Rows exactly on the cutoff are kept; only strictly older rows are removed.
 * Logs are deleted before jobs so their deletion is counted independently of
 * the cascade from removing an expired job.
 */
export function runRetention(db: Database, now: number, settings: Settings): RetentionResult {
  const logsBefore = now - settings.jobLogRetentionDays * DAY_MS;
  const jobsBefore = now - settings.jobRetentionDays * DAY_MS;
  const checksBefore = now - settings.checkRetentionDays * DAY_MS;

  const logs = deleteJobLogsBefore(db, logsBefore);
  const jobs = deleteJobsBefore(db, jobsBefore);
  const checks = deleteServiceChecksBefore(db, checksBefore);

  return { logs, jobs, checks };
}

/** Runs retention at startup and every 24 hours. */
export class RetentionRunner {
  private readonly db: Database;
  private readonly settings: RetentionOptions["settings"];
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly onError: ((error: unknown) => void) | undefined;

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = false;

  constructor(options: RetentionOptions) {
    this.db = options.db;
    this.settings = options.settings;
    this.intervalMs = options.intervalMs ?? RETENTION_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.onError = options.onError;
  }

  start(): void {
    if (this.running) {
      return;
    }

    this.running = true;
    this.stopped = false;
    this.runNow();
    this.timer = setInterval(() => {
      this.runNow();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    this.stopped = true;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** One retention pass; failures are reported instead of thrown. */
  runNow(): RetentionResult | undefined {
    if (this.stopped) {
      return undefined;
    }

    try {
      return runRetention(this.db, this.now(), resolveSettings(this.db, this.settings));
    } catch (error) {
      this.onError?.(error);
      return undefined;
    }
  }
}

/** Starts retention and returns an idempotent stop function. */
export function startRetention(options: RetentionOptions): () => void {
  const runner = new RetentionRunner(options);
  runner.start();
  return () => runner.stop();
}

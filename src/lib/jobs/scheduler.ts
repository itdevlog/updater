import type { Database } from "@/lib/db/client";
import { createJob, hasActiveJobForServerKind } from "@/lib/db/repositories/jobs";
import { listServers } from "@/lib/db/repositories/servers";
import { getSettings } from "@/lib/db/repositories/settings";
import type { Settings } from "@/lib/domain/settings";

/** How often the scheduler looks for servers whose check interval elapsed. */
export const SCHEDULER_TICK_MS = 60_000;

export const HOUR_MS = 60 * 60 * 1000;

export type SchedulerJobKind = "check" | "apt_check";

export interface DueServer {
  serverId: string;
  kind: SchedulerJobKind;
}

export type SettingsSource = Settings | (() => Settings);

export interface SchedulerOptions {
  db: Database;
  /**
   * Settings used for due calculations. A function is re-evaluated on every
   * tick so settings changes apply without a restart. Defaults to reading the
   * persisted settings from the database.
   */
  settings?: SettingsSource;
  intervalMs?: number;
  now?: () => number;
  /** Reports tick failures; the scheduler keeps running afterwards. */
  onError?: (error: unknown) => void;
}

const FNV_OFFSET_BASIS = 2_166_136_261;
const FNV_PRIME = 16_777_619;

/** Stable 32-bit FNV-1a hash, used only for spreading checks over time. */
export function hashServerId(serverId: string): number {
  let hash = FNV_OFFSET_BASIS;

  for (let index = 0; index < serverId.length; index += 1) {
    hash ^= serverId.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }

  return hash >>> 0;
}

/**
 * Deterministic per-server jitter in `[0, intervalMs)`. The same server always
 * gets the same offset, so restarts do not shuffle every check at once.
 */
export function schedulerJitter(serverId: string, intervalMs: number): number {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    return 0;
  }

  const span = Math.trunc(intervalMs);
  return span > 0 ? hashServerId(serverId) % span : 0;
}

/**
 * Returns the `check`/`apt_check` jobs that should be enqueued at `now`.
 *
 * A server is due when its last successful-or-attempted check is at least one
 * interval plus its deterministic jitter in the past. A never-checked server
 * is due immediately. Kinds with an already queued or running job for the same
 * server are skipped so the scheduler cannot duplicate work.
 */
export function computeDueServers(db: Database, now: number, settings: Settings): DueServer[] {
  const intervalMs = settings.checkIntervalHours * HOUR_MS;
  const due: DueServer[] = [];

  for (const server of listServers(db)) {
    const jitter = schedulerJitter(server.id, intervalMs);

    const checkDue = server.lastCheckAt === null || now >= server.lastCheckAt + intervalMs + jitter;
    if (checkDue && !hasActiveJobForServerKind(db, server.id, "check")) {
      due.push({ serverId: server.id, kind: "check" });
    }

    // APT checks are meaningless on non-Debian hosts.
    if (!server.aptAvailable) {
      continue;
    }

    const aptDue =
      server.lastAptCheckAt === null || now >= server.lastAptCheckAt + intervalMs + jitter;
    if (aptDue && !hasActiveJobForServerKind(db, server.id, "apt_check")) {
      due.push({ serverId: server.id, kind: "apt_check" });
    }
  }

  return due;
}

function resolveSettings(db: Database, source: SettingsSource | undefined): Settings {
  if (typeof source === "function") {
    return source();
  }
  return source ?? getSettings(db);
}

/**
 * Enqueues due check jobs. It only ever creates `check` and `apt_check` jobs;
 * applying updates is always a user action.
 */
export class JobScheduler {
  private readonly db: Database;
  private readonly settings: SettingsSource | undefined;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly onError: ((error: unknown) => void) | undefined;

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = false;

  constructor(options: SchedulerOptions) {
    this.db = options.db;
    this.settings = options.settings;
    this.intervalMs = options.intervalMs ?? SCHEDULER_TICK_MS;
    this.now = options.now ?? Date.now;
    this.onError = options.onError;
  }

  start(): void {
    if (this.running) {
      return;
    }

    this.running = true;
    this.stopped = false;
    this.tick();
    this.timer = setInterval(() => {
      this.tick();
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

  /** One scheduling pass; returns the jobs that were actually created. */
  tick(): DueServer[] {
    if (this.stopped) {
      return [];
    }

    let due: DueServer[];
    try {
      due = computeDueServers(this.db, this.now(), resolveSettings(this.db, this.settings));
    } catch (error) {
      this.report(error);
      return [];
    }

    const created: DueServer[] = [];
    for (const item of due) {
      try {
        createJob(this.db, {
          kind: item.kind,
          serverId: item.serverId,
          createdBy: "scheduler",
        });
        created.push(item);
      } catch (error) {
        // A single bad server must not block scheduling the rest.
        this.report(error);
      }
    }

    return created;
  }

  private report(error: unknown): void {
    this.onError?.(error);
  }
}

/** Starts the scheduler and returns an idempotent stop function. */
export function startScheduler(options: SchedulerOptions): () => void {
  const scheduler = new JobScheduler(options);
  scheduler.start();
  return () => scheduler.stop();
}

import type { Database } from "@/lib/db/client";
import type { JobRow } from "@/lib/db/schema";
import { getJob } from "@/lib/db/repositories/jobs";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import type { JobKind, JobResult } from "@/lib/domain/job";
import { isJobKind } from "@/lib/domain/job";
import { errorCodeOf, UpdaterError } from "@/lib/errors";

import { jobLogBus, type JobLogBus } from "./bus";
import { executeJob, JOB_TIMEOUTS, type JobDeps } from "./execute";
import { JobLogWriter } from "./log-writer";
import { cancelQueuedJob, claimNextJob, finishJob } from "./queue";

/** Kinds a user may cancel; apply jobs are rejected explicitly. */
const CANCELLABLE_KINDS: ReadonlySet<JobKind> = new Set(["scan", "check", "apt_check"]);

export interface JobWorkerSettings {
  globalConcurrency: number;
  logMaxBytes?: number;
}

/**
 * A function is re-evaluated on every tick/job, so settings edited from the
 * dashboard apply without restarting the worker.
 */
export type JobWorkerSettingsSource = JobWorkerSettings | (() => JobWorkerSettings);

export type JobRun = (job: JobRow, log: JobLogWriter, signal: AbortSignal) => Promise<void>;

export interface JobWorkerOptions {
  db: Database;
  deps: JobDeps;
  settings: JobWorkerSettingsSource;
  bus?: JobLogBus;
  /** Defaults to `executeJob`; injectable for scheduler/unit tests. */
  run?: JobRun;
  intervalMs?: number;
  /** Per-kind overrides, mostly for tests. */
  timeouts?: Partial<Record<JobKind, number>>;
  now?: () => number;
}

interface ActiveJob {
  serverId: string;
  controller: AbortController;
  promise: Promise<void>;
}

function errorText(error: unknown): string {
  if (error instanceof UpdaterError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** One job per server; the queue claim enforces that across workers too. */
function timeoutFor(kind: JobKind, overrides?: Partial<Record<JobKind, number>>): number {
  return overrides?.[kind] ?? JOB_TIMEOUTS[kind];
}

/**
 * In-process worker. `tick()` claims up to the global concurrency limit while
 * never claiming two jobs for the same server, launches them with an abort
 * controller, and records the terminal status exactly once.
 */
export class JobWorker {
  private readonly db: Database;
  private readonly deps: JobDeps;
  private readonly settings: JobWorkerSettingsSource;
  private readonly bus: JobLogBus;
  private readonly run: JobRun;
  private readonly intervalMs: number;
  private readonly timeouts: Partial<Record<JobKind, number>> | undefined;
  private readonly now: () => number;

  private readonly active = new Map<string, ActiveJob>();
  private readonly cancelRequested = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopping = false;
  private disposed = false;

  constructor(options: JobWorkerOptions) {
    this.db = options.db;
    this.deps = options.deps;
    this.settings = options.settings;
    this.bus = options.bus ?? jobLogBus;
    this.intervalMs = options.intervalMs ?? 1_000;
    this.timeouts = options.timeouts;
    this.now = options.now ?? options.deps.now ?? Date.now;
    this.run =
      options.run ??
      ((job, log, signal) => executeJob(this.deps, job, log, { signal, now: this.now }));
  }

  start(): void {
    if (this.running || this.disposed) {
      return;
    }

    this.running = true;
    this.tick();
    this.timer = setInterval(() => {
      this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    this.stopping = true;

    for (const entry of this.active.values()) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort(new UpdaterError("INTERNAL", "worker is shutting down"));
      }
    }

    await this.waitForIdle();
    this.disposed = true;
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Claims and launches as many jobs as the concurrency limit allows. Returns
   * the number of jobs started. Safe to call without `start()` in tests.
   */
  tick(): number {
    if (this.disposed) {
      return 0;
    }

    const concurrency = Math.max(1, Math.trunc(this.currentSettings().globalConcurrency));
    let available = concurrency - this.active.size;
    let started = 0;

    while (available > 0) {
      const activeServers = new Set([...this.active.values()].map((entry) => entry.serverId));
      const job = claimNextJob(this.db, { activeServers, now: this.now() });
      if (job === null) {
        break;
      }

      this.startJob(job);
      started += 1;
      available -= 1;
    }

    return started;
  }

  /** Waits until every currently running job has finished and been recorded. */
  async waitForIdle(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active.values()].map((entry) => entry.promise));
    }
  }

  /**
   * Cancels a queued or running scan/check job. Apply and apt-apply jobs are
   * rejected with `JOB_NOT_CANCELLABLE`.
   */
  cancel(jobId: string): boolean {
    const job = getJob(this.db, jobId);
    if (job === undefined) {
      throw new UpdaterError("NOT_FOUND", `Job "${jobId}" not found`);
    }
    if (!isJobKind(job.kind) || !CANCELLABLE_KINDS.has(job.kind)) {
      throw new UpdaterError("JOB_NOT_CANCELLABLE", `Job kind "${job.kind}" cannot be cancelled`);
    }

    const entry = this.active.get(jobId);
    if (entry !== undefined) {
      this.cancelRequested.add(jobId);
      if (!entry.controller.signal.aborted) {
        entry.controller.abort(new UpdaterError("INTERNAL", "job cancelled"));
      }
      return true;
    }

    const cancelled = cancelQueuedJob(this.db, jobId, this.now());
    if (cancelled) {
      this.bus.publishEnd(jobId);
    }
    return cancelled;
  }

  private startJob(job: JobRow): void {
    const controller = new AbortController();
    const maxBytes = this.currentSettings().logMaxBytes ?? DEFAULT_SETTINGS.logMaxBytes;
    const writer = new JobLogWriter(this.db, job.id, this.bus, maxBytes, this.now);
    const timeoutMs = timeoutFor(job.kind as JobKind, this.timeouts);

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!controller.signal.aborted) {
          controller.abort(
            new UpdaterError(
              "COMMAND_TIMEOUT",
              `Job "${job.id}" exceeded its ${timeoutMs} ms timeout`,
            ),
          );
        }
      }, timeoutMs);
      timer.unref?.();
    }

    const entry: ActiveJob = {
      serverId: job.serverId,
      controller,
      promise: Promise.resolve(),
    };
    // Register before the first await so the concurrency and server checks see
    // this server immediately.
    this.active.set(job.id, entry);

    entry.promise = (async () => {
      let result: JobResult | undefined;

      try {
        this.safeLog(writer, `${job.kind} job started`);
        await this.run(job, writer, controller.signal);

        if (this.cancelRequested.has(job.id)) {
          this.safeLog(writer, "Job cancelled");
          result = { status: "cancelled", finishedAt: this.now() };
        } else {
          this.safeLog(writer, "Job succeeded");
          result = { status: "succeeded", exitCode: 0, finishedAt: this.now() };
        }
      } catch (error) {
        const reason: unknown = controller.signal.reason;

        if (this.cancelRequested.has(job.id)) {
          this.safeLog(writer, "Job cancelled");
          result = { status: "cancelled", finishedAt: this.now() };
        } else if (reason instanceof UpdaterError && reason.code === "COMMAND_TIMEOUT") {
          this.safeLog(writer, `Job timed out: ${reason.message}`);
          result = {
            status: "failed",
            errorCode: "COMMAND_TIMEOUT",
            errorMessage: reason.message,
            finishedAt: this.now(),
          };
        } else if (this.stopping) {
          this.safeLog(writer, "Job interrupted by shutdown");
          result = { status: "interrupted", finishedAt: this.now() };
        } else {
          const code = errorCodeOf(error);
          const message = errorText(error);
          this.safeLog(writer, `Job failed: ${code}: ${message}`);
          result = {
            status: "failed",
            errorCode: code,
            errorMessage: message,
            finishedAt: this.now(),
          };
        }
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        this.cancelRequested.delete(job.id);
        this.active.delete(job.id);

        try {
          if (result !== undefined) {
            finishJob(this.db, job.id, result);
          }
        } catch {
          // The server (and job) may have been deleted while running.
        } finally {
          this.bus.publishEnd(job.id);
        }
      }
    })().catch(() => {
      // Defensive: job accounting and bus delivery must never produce an
      // unhandled rejection that terminates the process.
    });
  }

  private safeLog(writer: JobLogWriter, message: string): void {
    try {
      writer.system(message);
    } catch {
      // Logging must never change the job outcome.
    }
  }

  private currentSettings(): JobWorkerSettings {
    return typeof this.settings === "function" ? this.settings() : this.settings;
  }
}

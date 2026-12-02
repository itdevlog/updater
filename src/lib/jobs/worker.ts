import type { Database } from "@/lib/db/client";
import type { JobRow } from "@/lib/db/schema";
import {
  cancelQueuedJob,
  claimNextJob,
  finishJob,
  getJob,
  requestRunningCancellation,
} from "@/lib/db/repositories/jobs";
import type { JobKind, JobResult } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { JobLogBus } from "./bus";
import { executeJob, JOB_TIMEOUTS_MS, type JobDeps } from "./execute";
import { JobLogWriter, DEFAULT_LOG_MAX_BYTES } from "./log-writer";

const WORKER_INTERVAL_MS = 1_000;

export interface JobWorkerSettings {
  globalConcurrency: number;
  logMaxBytes?: number;
}

export interface JobRunContext {
  signal: AbortSignal;
}

export type JobRun = (job: JobRow, context: JobRunContext) => Promise<JobResult | void>;

export interface JobWorkerOptions {
  db: Database;
  deps: JobDeps;
  settings: JobWorkerSettings;
  /** Test seam; production uses the built-in executeJob wrapper. */
  run?: JobRun;
  now?: () => number;
  bus?: JobLogBus;
}

type AbortReason = "timeout" | "cancel" | "stop";

interface ActiveJob {
  readonly job: JobRow;
  readonly controller: AbortController;
  abortReason: AbortReason | null;
  promise: Promise<void>;
}

/**
 * In-process worker. `tick()` is deterministic and interval-free for tests;
 * `start()` additionally runs it once per second.
 */
export class JobWorker {
  readonly bus: JobLogBus;
  private readonly db: Database;
  private readonly deps: JobDeps;
  private readonly globalConcurrency: number;
  private readonly logMaxBytes: number;
  private readonly run: JobRun | undefined;
  private readonly now: () => number;
  private readonly active = new Map<string, ActiveJob>();
  private readonly activeServers = new Set<string>();
  private interval: ReturnType<typeof setInterval> | undefined;
  private tickPromise: Promise<void> | undefined;

  constructor(options: JobWorkerOptions) {
    if (
      !Number.isInteger(options.settings.globalConcurrency) ||
      options.settings.globalConcurrency < 1
    ) {
      throw new UpdaterError("CONFIG_INVALID", "globalConcurrency must be a positive integer");
    }

    this.db = options.db;
    this.deps = options.deps;
    this.globalConcurrency = options.settings.globalConcurrency;
    this.logMaxBytes = options.settings.logMaxBytes ?? DEFAULT_LOG_MAX_BYTES;
    this.run = options.run;
    this.now = options.now ?? (() => Date.now());
    this.bus = options.bus ?? new JobLogBus();
  }

  /** Claims and starts as many jobs as the global and per-server limits allow. */
  tick(): Promise<void> {
    if (this.tickPromise !== undefined) {
      return this.tickPromise;
    }

    const promise = this.tickOnce().finally(() => {
      this.tickPromise = undefined;
    });
    this.tickPromise = promise;

    return promise;
  }

  /** Starts the 1-second loop. Jobs are not started before the first tick. */
  start(): void {
    if (this.interval !== undefined) {
      return;
    }

    void this.tick().catch((error: unknown) => this.logTickFailure(error));
    this.interval = setInterval(() => {
      void this.tick().catch((error: unknown) => this.logTickFailure(error));
    }, WORKER_INTERVAL_MS);
    this.interval.unref?.();
  }

  /** Stops the loop and aborts cancellable in-flight read-only jobs. */
  async stop(): Promise<void> {
    if (this.interval !== undefined) {
      clearInterval(this.interval);
      this.interval = undefined;
    }

    for (const active of this.active.values()) {
      if (!isCancellable(active.job.kind) || active.abortReason !== null) {
        continue;
      }
      active.abortReason = "stop";
      active.controller.abort();
    }

    await this.waitForIdle();
  }

  /**
   * Cancels a queued job of any kind, or requests cancellation of a running
   * read-only job. Running apply/apt_apply throw `JOB_NOT_CANCELLABLE`.
   */
  cancel(jobId: string): boolean {
    const now = this.now();
    if (cancelQueuedJob(this.db, jobId, now)) {
      return true;
    }

    const job = getJob(this.db, jobId);
    if (job === undefined || job.status !== "running") {
      return false;
    }

    // The repository enforces JOB_NOT_CANCELLABLE for running apply/apt_apply.
    if (!requestRunningCancellation(this.db, jobId, now)) {
      return false;
    }

    const active = this.active.get(jobId);
    if (active !== undefined && active.abortReason === null) {
      active.abortReason = "cancel";
      active.controller.abort();
    }

    return true;
  }

  /** Resolves when every job started by this worker has settled. */
  async waitForIdle(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active.values()].map((active) => active.promise));
    }
  }

  /** Resolves when one specific job started by this worker has settled. */
  async waitForJob(jobId: string): Promise<void> {
    const active = this.active.get(jobId);
    if (active !== undefined) {
      await active.promise;
    }
  }

  private async tickOnce(): Promise<void> {
    this.pollCancellations();

    while (this.active.size < this.globalConcurrency) {
      const job = claimNextJob(this.db, {
        activeServers: this.activeServers,
        now: this.now(),
      });
      if (job === null) {
        return;
      }
      this.launch(job);
    }
  }

  private launch(job: JobRow): void {
    if (job.cancelRequestedAt !== null && isCancellable(job.kind)) {
      finishJob(this.db, job.id, { status: "cancelled", finishedAt: this.now() });
      return;
    }

    const controller = new AbortController();
    const active: ActiveJob = {
      job,
      controller,
      abortReason: null,
      promise: Promise.resolve(),
    };
    this.active.set(job.id, active);
    this.activeServers.add(job.serverId);

    active.promise = this.runJob(active)
      .catch((error: unknown) => {
        // Every terminal path is handled inside runJob; a persistence failure
        // during shutdown must be logged, not become an unhandled rejection.
        getLogger().error(
          { event: "worker.job_persistence_failed", jobId: job.id, error: errorMessage(error) },
          "job terminal persistence failed",
        );
      })
      .finally(() => {
        if (this.active.get(job.id) === active) {
          this.active.delete(job.id);
          this.activeServers.delete(job.serverId);
        }
      });
  }

  private async runJob(active: ActiveJob): Promise<void> {
    const { job, controller } = active;
    const timeoutMs = JOB_TIMEOUTS_MS[job.kind as JobKind] ?? JOB_TIMEOUTS_MS.check;
    const timer = setTimeout(() => {
      if (active.abortReason === null) {
        active.abortReason = "timeout";
        controller.abort();
      }
    }, timeoutMs);
    timer.unref?.();

    try {
      const execution = this.invoke(job, { signal: controller.signal });
      const result = await raceAbort(execution, controller.signal);

      if (active.abortReason === "stop") {
        return;
      }
      if (active.abortReason === "cancel" || this.hasCancellationRequest(job.id)) {
        this.finish(active, {
          status: "cancelled",
          finishedAt: this.now(),
        });
        return;
      }

      this.finishSucceeded(active, result ?? undefined);
    } catch (error) {
      if (active.abortReason === "stop") {
        return;
      }
      if (active.abortReason === "cancel" || this.hasCancellationRequest(job.id)) {
        this.finish(active, { status: "cancelled", finishedAt: this.now() });
        return;
      }
      if (active.abortReason === "timeout") {
        this.finish(active, {
          status: "failed",
          finishedAt: this.now(),
          errorCode: "COMMAND_TIMEOUT",
          errorMessage: `Job ${job.kind} exceeded its ${timeoutMs} ms timeout`,
        });
        return;
      }

      const details = errorDetails(error);
      this.finish(active, {
        status: "failed",
        finishedAt: this.now(),
        errorCode: details.errorCode,
        errorMessage: details.errorMessage,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private invoke(job: JobRow, context: JobRunContext): Promise<JobResult | void> {
    if (this.run !== undefined) {
      return this.run(job, context);
    }

    return this.executeWithLogs(job, context);
  }

  private async executeWithLogs(
    job: JobRow,
    context: JobRunContext,
  ): Promise<JobResult | undefined> {
    const writer = new JobLogWriter(this.db, job.id, this.bus, this.logMaxBytes, this.now);

    try {
      writer.info(`Starting ${job.kind} job ${job.id}`);
      const result = await executeJob(
        {
          ...this.deps,
          signal: context.signal,
          now: this.now,
          timeoutMs: JOB_TIMEOUTS_MS[job.kind as JobKind] ?? JOB_TIMEOUTS_MS.check,
        },
        job,
        writer,
      );
      writer.info(`Finished ${job.kind} job ${job.id}`);

      return result ?? undefined;
    } finally {
      await writer.close();
    }
  }

  private finishSucceeded(active: ActiveJob, result: JobResult | undefined): void {
    if (this.hasCancellationRequest(active.job.id)) {
      this.finish(active, { status: "cancelled", finishedAt: this.now() });
      return;
    }

    const finished = finishJob(this.db, active.job.id, {
      status: "succeeded",
      finishedAt: this.now(),
      ...(result === undefined ? {} : { result }),
    });
    if (!finished && this.hasCancellationRequest(active.job.id)) {
      this.finish(active, { status: "cancelled", finishedAt: this.now() });
    }
  }

  private finish(
    active: ActiveJob,
    input: {
      status: "succeeded" | "failed" | "cancelled";
      finishedAt: number;
      errorCode?: Parameters<typeof finishJob>[2]["errorCode"];
      errorMessage?: string;
      result?: JobResult;
    },
  ): void {
    finishJob(this.db, active.job.id, input);
  }

  private logTickFailure(error: unknown): void {
    getLogger().error(
      { event: "worker.tick_failed", error: errorMessage(error) },
      "worker tick failed",
    );
  }

  private hasCancellationRequest(jobId: string): boolean {
    const stored = getJob(this.db, jobId);
    return stored !== undefined && stored.cancelRequestedAt !== null;
  }

  private pollCancellations(): void {
    for (const active of this.active.values()) {
      if (active.abortReason !== null || !isCancellable(active.job.kind)) {
        continue;
      }
      if (this.hasCancellationRequest(active.job.id)) {
        active.abortReason = "cancel";
        active.controller.abort();
      }
    }
  }
}

function isCancellable(kind: string): boolean {
  return kind !== "apply" && kind !== "apt_apply";
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new UpdaterError("COMMAND_FAILED", "Job was aborted"));
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      reject(new UpdaterError("COMMAND_FAILED", "Job was aborted"));
    };

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorDetails(error: unknown): {
  errorCode: Parameters<typeof finishJob>[2]["errorCode"];
  errorMessage: string;
} {
  if (error instanceof UpdaterError) {
    return { errorCode: error.code, errorMessage: error.message };
  }

  return {
    errorCode: "INTERNAL",
    errorMessage: error instanceof Error ? error.message : "Internal error",
  };
}

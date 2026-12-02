import type { Database } from "@/lib/db/client";
import { getJob } from "@/lib/db/repositories/jobs";
import { listJobLogsAfter } from "@/lib/db/repositories/logs";
import type { JobRow } from "@/lib/db/schema";
import { isJobStream, isTerminalJobStatus } from "@/lib/domain/job";
import { getLogger } from "@/lib/logger";
import { getRuntime } from "@/lib/runtime";
import {
  DEFAULT_MAX_BUFFERED,
  JobLogBus,
  type JobLogEntry,
  type JobLogEvent,
  type JobLogListener,
  type JobLogSubscribeOptions,
  type JobLogSubscription,
} from "./bus";

export const DEFAULT_HEARTBEAT_MS = 15_000;
export const SSE_BACKLOG_BATCH_SIZE = 1000;
export const SSE_MAX_BACKLOG_BATCHES = 1000;

export interface JobLogStreamHooks {
  /** Runs after the live subscription exists and before the backlog is read. */
  afterSubscribe?: () => void | Promise<void>;
  /** Runs after the backlog is written and before buffered live entries are flushed. */
  afterBacklog?: () => void | Promise<void>;
  /** Runs immediately before the final terminal-status recheck. */
  beforeTerminalCheck?: () => void | Promise<void>;
}

/** Minimal bus contract so tests can deterministically defer live delivery. */
export interface JobLogBusLike {
  subscribe(
    jobId: string,
    listener: JobLogListener,
    options?: JobLogSubscribeOptions,
  ): JobLogSubscription;
}

export interface JobLogStreamOptions {
  db: Database;
  bus: JobLogBusLike;
  jobId: string;
  afterSeq: number;
  maxBuffered?: number;
  heartbeatMs?: number;
  signal?: AbortSignal;
  /** Deterministic race seams used by integration tests. */
  hooks?: JobLogStreamHooks;
}

export interface JobLogStream {
  readonly stream: ReadableStream<Uint8Array>;
}

let fallbackBus: JobLogBus | undefined;

/**
 * The worker owns the live bus for the process. The fallback only covers the
 * short window before runtime initialization in tests or during boot; no jobs
 * can publish logs before the runtime exists.
 */
export function getJobLogBus(): JobLogBus {
  return getRuntime()?.worker.bus ?? (fallbackBus ??= new JobLogBus());
}

/**
 * Race-free SSE stream for one job:
 *
 * 1. subscribe to live events and buffer them;
 * 2. read the backlog after the validated Last-Event-ID;
 * 3. sort live entries by sequence and drop everything already sent;
 * 4. recheck the terminal status, read any final rows still missing from the
 *    database, and only then emit `end`.
 *
 * Every phase (backlog, live and the final drain) writes through one bounded
 * outbound queue. Backlog/final rows wait for reader capacity; live rows that
 * arrive while the queue is full close the stream with `overflow`, and the
 * browser reconnects with its last received event id.
 */
export function createJobLogStream(options: JobLogStreamOptions): JobLogStream {
  const { db, bus, jobId, afterSeq, hooks = {}, signal } = options;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const maxBuffered = options.maxBuffered ?? DEFAULT_MAX_BUFFERED;
  const encoder = new TextEncoder();

  if (!Number.isInteger(afterSeq) || afterSeq < 0) {
    throw new Error("SSE afterSeq must be a non-negative integer");
  }
  if (!Number.isInteger(heartbeatMs) || heartbeatMs < 1) {
    throw new Error("SSE heartbeatMs must be a positive integer");
  }

  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let subscription: JobLogSubscription | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let closing = false;
  let ending = false;
  let lastSeq = afterSeq;
  let backlogDone = false;
  let endPending = false;
  const pendingLive: JobLogEntry[] = [];
  const outbound: string[] = [];
  const capacityWaiters: Array<() => void> = [];

  function inFlightBuffered(): number {
    if (controller === undefined) {
      return 0;
    }

    const desired = controller.desiredSize;

    return desired !== null && desired <= 0 ? 1 : 0;
  }

  function bufferedCount(): number {
    return outbound.length + inFlightBuffered();
  }

  function canAccept(): boolean {
    return bufferedCount() < maxBuffered;
  }

  function releaseCapacityWaiters(): void {
    while (capacityWaiters.length > 0) {
      capacityWaiters.shift()?.();
    }
  }

  function wakeCapacityWaiters(): void {
    while (capacityWaiters.length > 0 && canAccept()) {
      capacityWaiters.shift()?.();
    }
  }

  function pump(): void {
    if (closed || controller === undefined) {
      return;
    }

    while (outbound.length > 0 && (controller.desiredSize ?? 0) > 0) {
      const chunk = outbound.shift();
      if (chunk === undefined) {
        break;
      }

      try {
        controller.enqueue(encoder.encode(chunk));
      } catch {
        closeImmediately();
        return;
      }
    }

    wakeCapacityWaiters();
    if (closing && outbound.length === 0) {
      finalizeClose();
    }
  }

  function cleanup(): void {
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    signal?.removeEventListener("abort", onAbort);
    subscription?.unsubscribe();
    subscription = undefined;
  }

  function finalizeClose(): void {
    if (closed) {
      return;
    }

    closed = true;
    closing = true;
    cleanup();
    outbound.length = 0;
    releaseCapacityWaiters();

    try {
      controller?.close();
    } catch {
      // The client may already have cancelled its reader.
    }
  }

  /** Abort/cancel path: stop immediately without flushing queued output. */
  function closeImmediately(): void {
    if (closed) {
      return;
    }

    finalizeClose();
  }

  async function enqueueAwaitingCapacity(text: string): Promise<boolean> {
    if (closed || closing) {
      return false;
    }

    while (!canAccept()) {
      await new Promise<void>((resolve) => {
        capacityWaiters.push(resolve);
      });
      if (closed || closing) {
        return false;
      }
    }

    outbound.push(text);
    pump();

    return true;
  }

  function enqueueLive(text: string): boolean {
    if (closed || closing) {
      return false;
    }
    if (!canAccept()) {
      finishWithOverflow();
      return false;
    }

    outbound.push(text);
    pump();

    return true;
  }

  function enqueueControl(text: string): void {
    if (closed || closing || !canAccept()) {
      return;
    }

    outbound.push(text);
    pump();
  }

  function prepareLog(entry: JobLogEntry): string | null {
    if (entry.seq <= lastSeq) {
      return null;
    }

    lastSeq = entry.seq;

    return `id: ${entry.seq}\nevent: log\ndata: ${JSON.stringify({
      seq: entry.seq,
      stream: entry.stream,
      chunk: entry.chunk,
      createdAt: entry.createdAt,
    })}\n\n`;
  }

  function writeLiveLog(entry: JobLogEntry): boolean {
    const chunk = prepareLog(entry);

    return chunk === null || enqueueLive(chunk);
  }

  async function writeFinalLog(entry: JobLogEntry): Promise<boolean> {
    const chunk = prepareLog(entry);

    return chunk === null || enqueueAwaitingCapacity(chunk);
  }

  function finishWithOverflow(): void {
    if (closed || closing) {
      return;
    }

    outbound.length = 0;
    closing = true;
    releaseCapacityWaiters();

    // Queue the overflow marker directly after any chunk already held by the
    // controller, then close immediately. A slow client must not keep the HTTP
    // stream open just because it is not pulling.
    try {
      controller?.enqueue(
        encoder.encode(
          'event: overflow\ndata: {"code":"INTERNAL","message":"Live log buffer overflowed"}\n\n',
        ),
      );
    } catch {
      // The client may already have cancelled its reader.
    }

    finalizeClose();
  }

  async function drainFinalRows(): Promise<void> {
    let cursor = lastSeq;

    for (let batch = 0; batch < SSE_MAX_BACKLOG_BATCHES; batch += 1) {
      const rows = listJobLogsAfter(db, jobId, cursor, SSE_BACKLOG_BATCH_SIZE);
      if (rows.length === 0) {
        return;
      }

      for (const row of rows) {
        const written = await writeFinalLog({
          ...row,
          stream: isJobStream(row.stream) ? row.stream : "system",
        });
        if (!written) {
          return;
        }
        cursor = Math.max(cursor, row.seq);
      }

      if (rows.length < SSE_BACKLOG_BATCH_SIZE) {
        return;
      }
    }
  }

  /**
   * Terminal finalization: deliver any last bus events, read every stored row
   * after `lastSeq`, and only then append `end`. This is what prevents final
   * live rows from being lost when the terminal DB state is observed first.
   */
  async function finishWithEnd(): Promise<void> {
    if (closed || closing || ending) {
      return;
    }
    ending = true;

    // Let already-scheduled bus callbacks run before the authoritative read.
    await Promise.resolve();
    await drainFinalRows();
    if (closed || closing) {
      return;
    }

    const ended = await enqueueAwaitingCapacity("event: end\ndata: {}\n\n");
    if (!ended) {
      return;
    }

    closing = true;
    pump();
  }

  function safeFinishWithEnd(): Promise<void> {
    return finishWithEnd().catch((error: unknown) => {
      getLogger().error(
        {
          event: "sse.terminal_failed",
          jobId,
          error: error instanceof Error ? error.message : String(error),
        },
        "SSE terminal finalization failed",
      );
      closeImmediately();
    });
  }

  function onEvent(event: JobLogEvent): void {
    if (closed || closing) {
      return;
    }

    if (event.type === "entry") {
      if (backlogDone) {
        writeLiveLog(event.entry);
        return;
      }

      pendingLive.push(event.entry);
      if (pendingLive.length > maxBuffered) {
        finishWithOverflow();
      }
      return;
    }

    if (event.type === "end") {
      if (backlogDone) {
        void safeFinishWithEnd();
      } else {
        endPending = true;
      }
      return;
    }

    finishWithOverflow();
  }

  function onAbort(): void {
    closeImmediately();
  }

  async function run(): Promise<void> {
    try {
      await hooks.afterSubscribe?.();
      if (closed || closing) {
        return;
      }

      let cursor = afterSeq;
      for (let batch = 0; batch < SSE_MAX_BACKLOG_BATCHES; batch += 1) {
        const rows = listJobLogsAfter(db, jobId, cursor, SSE_BACKLOG_BATCH_SIZE);
        if (rows.length === 0) {
          break;
        }

        for (const row of rows) {
          const written = await writeFinalLog({
            ...row,
            stream: isJobStream(row.stream) ? row.stream : "system",
          });
          if (!written) {
            return;
          }
          cursor = row.seq;
        }
        if (rows.length < SSE_BACKLOG_BATCH_SIZE) {
          break;
        }
      }

      if (closed || closing) {
        return;
      }

      await hooks.afterBacklog?.();
      if (closed || closing) {
        return;
      }

      // Let the bus flush entries that were published while the backlog was
      // being read, then merge them in sequence order with the dedupe guard.
      await Promise.resolve();
      if (closed || closing) {
        return;
      }

      backlogDone = true;
      pendingLive.sort((left, right) => left.seq - right.seq);
      for (const entry of pendingLive.splice(0)) {
        if (!writeLiveLog(entry)) {
          return;
        }
      }
      if (endPending) {
        await finishWithEnd();
        return;
      }

      await hooks.beforeTerminalCheck?.();
      if (closed || closing) {
        return;
      }

      // The worker publishes `end` immediately before writing the terminal row.
      // This second read, followed by the final-row drain, closes the race.
      const current = getJob(db, jobId);
      if (current === undefined || isTerminalJobStatus(current.status)) {
        await finishWithEnd();
        return;
      }

      startHeartbeat();
    } catch (error) {
      getLogger().error(
        {
          event: "sse.stream_failed",
          jobId,
          error: error instanceof Error ? error.message : String(error),
        },
        "SSE backlog or live read failed",
      );
      await safeFinishWithEnd();
    }
  }

  function startHeartbeat(): void {
    if (closed || closing || heartbeat !== undefined) {
      return;
    }

    heartbeat = setInterval(() => {
      if (closed || closing) {
        return;
      }

      try {
        // Heartbeats also recheck the terminal state; final rows are drained
        // before the end event by finishWithEnd itself.
        const current: JobRow | undefined = getJob(db, jobId);
        if (current === undefined || isTerminalJobStatus(current.status)) {
          void safeFinishWithEnd();
          return;
        }

        enqueueControl(`: ping\n\n`);
      } catch (error) {
        getLogger().error(
          {
            event: "sse.heartbeat_failed",
            jobId,
            error: error instanceof Error ? error.message : String(error),
          },
          "SSE heartbeat recheck failed",
        );
      }
    }, heartbeatMs);
    heartbeat.unref?.();
  }

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;

      if (signal?.aborted === true) {
        closeImmediately();
        return;
      }

      subscription = bus.subscribe(jobId, onEvent, { maxBuffered });
      signal?.addEventListener("abort", onAbort, { once: true });
      void run().catch((error: unknown) => {
        getLogger().error(
          {
            event: "sse.run_failed",
            jobId,
            error: error instanceof Error ? error.message : String(error),
          },
          "SSE run failed",
        );
        closeImmediately();
      });
    },
    pull() {
      pump();
    },
    cancel() {
      closeImmediately();
    },
  });

  return { stream };
}

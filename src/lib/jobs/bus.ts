import type { JobStream } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";

export interface JobLogEntry {
  jobId: string;
  seq: number;
  stream: JobStream;
  chunk: string;
  createdAt: number;
}

export type JobLogEntryInput = Omit<JobLogEntry, "jobId">;

export type JobLogEvent =
  { type: "entry"; entry: JobLogEntry } | { type: "end" } | { type: "error"; error: UpdaterError };

export type JobLogListener = (event: JobLogEvent) => void | Promise<void>;

export interface JobLogSubscribeOptions {
  /** Maximum number of live entries buffered for one slow subscriber. */
  maxBuffered?: number;
}

export interface JobLogSubscription {
  readonly closed: boolean;
  unsubscribe(): void;
}

export const DEFAULT_MAX_BUFFERED = 1000;

interface Subscriber {
  readonly jobId: string;
  readonly listener: JobLogListener;
  readonly maxBuffered: number;
  readonly queue: JobLogEvent[];
  scheduled: boolean;
  closed: boolean;
}

/**
 * In-process fan-out for live job logs. Each subscriber owns a bounded queue;
 * a slow subscriber is closed with an error event so the SSE client can
 * reconnect and replay the backlog from SQLite instead of growing memory.
 */
export class JobLogBus {
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  subscribe(
    jobId: string,
    listener: JobLogListener,
    options: JobLogSubscribeOptions = {},
  ): JobLogSubscription {
    const maxBuffered = normalizeMaxBuffered(options.maxBuffered);
    const subscriber: Subscriber = {
      jobId,
      listener,
      maxBuffered,
      queue: [],
      scheduled: false,
      closed: false,
    };

    let subscribers = this.subscribers.get(jobId);
    if (subscribers === undefined) {
      subscribers = new Set();
      this.subscribers.set(jobId, subscribers);
    }
    subscribers.add(subscriber);

    return {
      get closed(): boolean {
        return subscriber.closed;
      },
      unsubscribe: () => {
        this.closeSubscriber(jobId, subscriber, false);
      },
    };
  }

  publish(jobId: string, entry: JobLogEntryInput): void {
    this.enqueue(jobId, { type: "entry", entry: { ...entry, jobId } }, false);
  }

  /** Delivers an end event after the entries already queued for a subscriber. */
  publishEnd(jobId: string): void {
    this.enqueue(jobId, { type: "end" }, true);
  }

  subscriberCount(jobId: string): number {
    return this.subscribers.get(jobId)?.size ?? 0;
  }

  private enqueue(jobId: string, event: JobLogEvent, bypassLimit: boolean): void {
    const subscribers = this.subscribers.get(jobId);
    if (subscribers === undefined) {
      return;
    }

    for (const subscriber of [...subscribers]) {
      if (subscriber.closed) {
        continue;
      }

      if (!bypassLimit && subscriber.queue.length >= subscriber.maxBuffered) {
        this.overflow(jobId, subscriber);
        continue;
      }

      subscriber.queue.push(event);
      this.schedule(subscriber);
    }
  }

  private overflow(jobId: string, subscriber: Subscriber): void {
    subscriber.queue.length = 0;
    subscriber.closed = true;
    this.remove(jobId, subscriber);
    subscriber.queue.push({
      type: "error",
      error: new UpdaterError(
        "INTERNAL",
        "Live log buffer overflowed; reconnect and replay from the last event id",
      ),
    });
    this.schedule(subscriber);
  }

  private schedule(subscriber: Subscriber): void {
    if (subscriber.scheduled) {
      return;
    }
    subscriber.scheduled = true;
    queueMicrotask(() => {
      void this.flush(subscriber);
    });
  }

  private async flush(subscriber: Subscriber): Promise<void> {
    subscriber.scheduled = false;

    while (subscriber.queue.length > 0) {
      const event = subscriber.queue.shift();
      if (event === undefined) {
        return;
      }

      try {
        await subscriber.listener(event);
      } catch {
        // A broken subscriber must not affect the writer or other subscribers.
      }

      if (event.type === "end") {
        subscriber.closed = true;
        subscriber.queue.length = 0;
        this.remove(subscriber.jobId, subscriber);
        return;
      }
      if (event.type === "error") {
        subscriber.queue.length = 0;
        this.remove(subscriber.jobId, subscriber);
        return;
      }
    }
  }

  private closeSubscriber(jobId: string, subscriber: Subscriber, deliverEnd: boolean): void {
    if (subscriber.closed) {
      return;
    }

    subscriber.closed = true;
    subscriber.queue.length = 0;
    this.remove(jobId, subscriber);

    if (deliverEnd) {
      subscriber.queue.push({ type: "end" });
      this.schedule(subscriber);
    }
  }

  private remove(jobId: string, subscriber: Subscriber): void {
    const subscribers = this.subscribers.get(jobId);
    if (subscribers === undefined) {
      return;
    }
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      this.subscribers.delete(jobId);
    }
  }
}

function normalizeMaxBuffered(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_MAX_BUFFERED;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new UpdaterError("VALIDATION_ERROR", "maxBuffered must be a positive integer");
  }

  return value;
}

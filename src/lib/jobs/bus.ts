import type { JobLogStream } from "@/lib/domain/job";

/** One persisted log chunk, published to live subscribers. */
export interface JobLogEntry {
  jobId: string;
  seq: number;
  stream: JobLogStream;
  chunk: string;
  createdAt: number;
}

/** Live events for a job's log stream. `end` fires when the job is finished. */
export type JobLogEvent = { type: "log"; entry: JobLogEntry } | { type: "end" };

export type JobLogListener = (event: JobLogEvent) => void;

/**
 * In-process fan-out for job log entries. The worker publishes every chunk it
 * persists, and the SSE route (Task 15) subscribes per job. Subscribers are
 * removed explicitly through the function returned by `subscribe`.
 */
export class JobLogBus {
  private readonly listeners = new Map<string, Set<JobLogListener>>();

  publish(entry: JobLogEntry): void {
    this.emit(entry.jobId, { type: "log", entry });
  }

  publishEnd(jobId: string): void {
    this.emit(jobId, { type: "end" });
  }

  subscribe(jobId: string, listener: JobLogListener): () => void {
    let listeners = this.listeners.get(jobId);
    if (listeners === undefined) {
      listeners = new Set();
      this.listeners.set(jobId, listeners);
    }
    listeners.add(listener);

    return () => {
      const current = this.listeners.get(jobId);
      if (current === undefined) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(jobId);
      }
    };
  }

  /** Number of live subscribers for a job; useful for leak checks in tests. */
  subscriberCount(jobId: string): number {
    return this.listeners.get(jobId)?.size ?? 0;
  }

  private emit(jobId: string, event: JobLogEvent): void {
    const listeners = this.listeners.get(jobId);
    if (listeners === undefined) {
      return;
    }

    // Copy so a listener can unsubscribe (or subscribe) while emitting.
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // A subscriber (for example a closed SSE stream) must never break the
        // publisher, another subscriber, or an in-flight job.
      }
    }
  }
}

/** Process-wide bus used by the runtime and the SSE route. */
export const jobLogBus = new JobLogBus();

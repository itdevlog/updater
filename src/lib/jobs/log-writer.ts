import { eq, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { jobLogs, jobs } from "@/lib/db/schema";
import type { JobStream } from "@/lib/domain/job";
import { getLogger } from "@/lib/logger";
import type { LogSink } from "@/lib/ssh/types";
import type { JobLogBus, JobLogEntry } from "./bus";

export const LOG_TRUNCATION_MARKER = "[log truncated]";
export const LOG_BUFFER_ENTRIES = 50;
export const LOG_BUFFER_MS = 100;
export const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024;

interface BufferedEntry {
  stream: JobStream;
  chunk: string;
  createdAt: number;
}

/**
 * Buffers job log chunks by entry count and time, accounts limits in UTF-8
 * bytes, and writes each batch in one short transaction. Once the byte limit is
 * crossed, the overflowing call keeps its sequence slot with an empty chunk and
 * exactly one truncation marker is written afterwards.
 */
export class JobLogWriter implements LogSink {
  private readonly buffer: BufferedEntry[] = [];
  private bufferedBytes = 0;
  private persistedBytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flushChain: Promise<void> = Promise.resolve();
  private closePromise: Promise<void> | undefined;
  private closed = false;
  private markerPending = false;
  private truncated = false;

  constructor(
    private readonly db: Database,
    readonly jobId: string,
    private readonly bus: JobLogBus,
    private readonly maxBytes: number = DEFAULT_LOG_MAX_BYTES,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(maxBytes) || maxBytes < 1) {
      throw new Error("Job log maxBytes must be a positive integer");
    }
  }

  info(message: string): void {
    this.append("system", ensureNewline(message));
  }

  system(message: string): void {
    this.append("system", ensureNewline(message));
  }

  command(command: string): void {
    this.append("system", ensureNewline(`$ ${command}`));
  }

  stdout(chunk: string): void {
    this.append("stdout", chunk);
  }

  stderr(chunk: string): void {
    this.append("stderr", chunk);
  }

  /** Writes every buffered entry. Safe to call repeatedly and concurrently. */
  flush(): Promise<void> {
    const run = (): Promise<void> => this.flushOnce();
    const next = this.flushChain.then(run, run);
    this.flushChain = next.catch(() => undefined);

    return next;
  }

  /**
   * Flushes exactly once, writes the pending truncation marker if needed, then
   * publishes the terminal end event. Repeated calls return the same promise.
   */
  close(): Promise<void> {
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.closed = true;
    this.clearTimer();
    if (this.markerPending) {
      this.markerPending = false;
      this.truncated = true;
      this.pushEntry("system", LOG_TRUNCATION_MARKER);
    }

    this.closePromise = (async () => {
      await this.flush();
      this.bus.publishEnd(this.jobId);
    })();

    return this.closePromise;
  }

  private append(stream: JobStream, chunk: string): void {
    if (this.closed || this.truncated || chunk.length === 0) {
      return;
    }

    if (this.markerPending) {
      this.markerPending = false;
      this.truncated = true;
      this.pushEntry("system", LOG_TRUNCATION_MARKER);
      return;
    }

    const bytes = Buffer.byteLength(chunk, "utf8");
    if (this.persistedBytes + this.bufferedBytes + bytes > this.maxBytes) {
      // Keep the sequence slot for this call but never persist its payload.
      this.pushEntry(stream, "");
      this.markerPending = true;
      this.scheduleFlush();
      return;
    }

    this.pushEntry(stream, chunk);
  }

  private pushEntry(stream: JobStream, chunk: string): void {
    const bytes = Buffer.byteLength(chunk, "utf8");
    this.buffer.push({ stream, chunk, createdAt: this.now() });
    this.bufferedBytes += bytes;

    if (this.buffer.length >= LOG_BUFFER_ENTRIES) {
      this.flushInBackground();
      return;
    }

    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.timer !== undefined) {
      return;
    }

    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flushInBackground();
    }, LOG_BUFFER_MS);
    this.timer.unref?.();
  }

  private flushInBackground(): void {
    void this.flush().catch((error: unknown) => {
      getLogger().error(
        {
          event: "log_writer.flush_failed",
          jobId: this.jobId,
          error: error instanceof Error ? error.message : String(error),
        },
        "background log flush failed",
      );
    });
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async flushOnce(): Promise<void> {
    this.clearTimer();
    if (this.buffer.length === 0) {
      return;
    }

    const entries = this.buffer.splice(0);
    const totalBytes = entries.reduce(
      (sum, entry) => sum + Buffer.byteLength(entry.chunk, "utf8"),
      0,
    );

    const stored = this.db.transaction(
      (tx) => {
        const maxSeq =
          tx
            .select({ value: sql<number | null>`max(${jobLogs.seq})` })
            .from(jobLogs)
            .where(eq(jobLogs.jobId, this.jobId))
            .get()?.value ?? 0;
        let seq = Number(maxSeq);
        const rows: JobLogEntry[] = [];

        for (const entry of entries) {
          seq += 1;
          tx.insert(jobLogs)
            .values({
              jobId: this.jobId,
              seq,
              stream: entry.stream,
              chunk: entry.chunk,
              createdAt: entry.createdAt,
            })
            .run();
          rows.push({
            jobId: this.jobId,
            seq,
            stream: entry.stream,
            chunk: entry.chunk,
            createdAt: entry.createdAt,
          });
        }

        tx.update(jobs)
          .set({ logBytes: sql`${jobs.logBytes} + ${totalBytes}` })
          .where(eq(jobs.id, this.jobId))
          .run();

        return rows;
      },
      { behavior: "immediate" },
    );

    this.persistedBytes += totalBytes;
    this.bufferedBytes = 0;

    for (const row of stored) {
      this.bus.publish(this.jobId, row);
    }
  }
}

function ensureNewline(message: string): string {
  return message.endsWith("\n") ? message : `${message}\n`;
}

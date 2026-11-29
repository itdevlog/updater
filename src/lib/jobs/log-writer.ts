import type { Database } from "@/lib/db/client";
import { getJob } from "@/lib/db/repositories/jobs";
import { appendJobLog } from "@/lib/db/repositories/logs";
import { DEFAULT_SETTINGS } from "@/lib/domain/settings";
import type { JobLogStream } from "@/lib/domain/job";
import type { LogSink } from "@/lib/ssh/types";

import type { JobLogBus } from "./bus";

/** Appended exactly once when a job reaches its log byte limit. */
export const LOG_TRUNCATED_MARKER = "[log truncated]";

function line(prefix: string, text: string): string {
  return `${prefix}${text}${text.endsWith("\n") ? "" : "\n"}`;
}

/**
 * Persists everything a job emits through the shared `LogSink` interface.
 * System and command lines carry stable prefixes; stderr stays in the same
 * stream with a marker. Once `maxBytes` is reached, content stops and the
 * truncation marker is written once, so a log can never grow without bound.
 */
export class JobLogWriter implements LogSink {
  private bytes: number;
  private truncated = false;

  constructor(
    private readonly db: Database,
    private readonly jobId: string,
    private readonly bus: JobLogBus | null = null,
    private readonly maxBytes: number = DEFAULT_SETTINGS.logMaxBytes,
    private readonly now: () => number = Date.now,
  ) {
    this.bytes = getJob(db, jobId)?.logBytes ?? 0;
  }

  /** `LogSink.info`; system messages and `info` share one format. */
  info(message: string): void {
    this.system(message);
  }

  system(message: string): void {
    this.append("system", line("[system] ", message));
  }

  command(command: string): void {
    this.append("system", line("$ ", command));
  }

  stdout(chunk: string): void {
    this.append("stdout", chunk);
  }

  stderr(chunk: string): void {
    this.append("stderr", line("[stderr] ", chunk));
  }

  /** True once the limit was hit and the marker was persisted. */
  get isTruncated(): boolean {
    return this.truncated;
  }

  private append(stream: JobLogStream, chunk: string): void {
    if (this.truncated || chunk === "") {
      return;
    }

    const size = Buffer.byteLength(chunk, "utf8");
    if (this.bytes + size > this.maxBytes) {
      this.writeTruncatedMarker();
      return;
    }

    const createdAt = this.now();
    const seq = appendJobLog(this.db, this.jobId, { stream, chunk, createdAt });
    this.bytes += size;
    this.bus?.publish({ jobId: this.jobId, seq, stream, chunk, createdAt });
  }

  private writeTruncatedMarker(): void {
    this.truncated = true;
    const createdAt = this.now();
    const seq = appendJobLog(this.db, this.jobId, {
      stream: "system",
      chunk: LOG_TRUNCATED_MARKER,
      createdAt,
    });
    this.bytes += Buffer.byteLength(LOG_TRUNCATED_MARKER, "utf8");
    this.bus?.publish({
      jobId: this.jobId,
      seq,
      stream: "system",
      chunk: LOG_TRUNCATED_MARKER,
      createdAt,
    });
  }
}

import { jsonError, toErrorResponse } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";
import { listJobLogsAfter } from "@/lib/db/repositories/logs";
import type { JobLogStream } from "@/lib/domain/job";
import { jobLogBus, type JobLogEntry } from "@/lib/jobs/bus";
import {
  formatSseLogEvent,
  parseAfterSeq,
  SSE_END,
  SSE_HEADERS,
  SSE_HEARTBEAT,
  SSE_HEARTBEAT_MS,
} from "@/lib/jobs/sse";
import { getRuntime } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BACKLOG_PAGE_SIZE = 1_000;

export interface JobLogsRouteContext {
  params: Promise<{ id: string }>;
}

function isActiveStatus(status: string): boolean {
  return status === "queued" || status === "running";
}

/**
 * Streams one job's persisted and live log chunks. The live subscription is
 * installed before the backlog is replayed; live chunks that arrive during the
 * replay are buffered and merged by sequence number, so no entry is lost or
 * sent twice. `Last-Event-ID` (EventSource reconnects) and `?after` both resume
 * after the given sequence.
 */
export async function GET(request: Request, context: JobLogsRouteContext): Promise<Response> {
  try {
    const { id } = await context.params;
    const db = getDb();
    const job = getJob(db, id);
    if (job === undefined) {
      return jsonError("NOT_FOUND", "Job not found", 404);
    }

    const url = new URL(request.url);
    const afterSeq = parseAfterSeq(
      request.headers.get("last-event-id"),
      url.searchParams.get("after"),
    );
    const bus = getRuntime()?.bus ?? jobLogBus;
    const encoder = new TextEncoder();
    let cleanup = () => {};

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let unsubscribe = () => {};

        const close = () => {
          if (closed) {
            return;
          }
          closed = true;
          if (heartbeat !== undefined) {
            clearInterval(heartbeat);
            heartbeat = undefined;
          }
          unsubscribe();
          request.signal.removeEventListener("abort", close);
          try {
            controller.close();
          } catch {
            // The consumer may have cancelled the stream first.
          }
        };
        cleanup = close;

        const send = (text: string) => {
          if (closed) {
            return;
          }
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            close();
          }
        };

        const finish = () => {
          send(SSE_END);
          close();
        };

        let lastSeq = afterSeq;
        let replaying = true;
        let endPending = false;
        const buffered: JobLogEntry[] = [];

        const writeEntry = (entry: JobLogEntry) => {
          if (entry.seq <= lastSeq) {
            return;
          }
          lastSeq = entry.seq;
          send(formatSseLogEvent(entry));
        };

        unsubscribe = bus.subscribe(id, (event) => {
          if (event.type === "log") {
            if (replaying) {
              buffered.push(event.entry);
            } else {
              writeEntry(event.entry);
            }
            return;
          }

          if (replaying) {
            endPending = true;
          } else {
            finish();
          }
        });
        request.signal.addEventListener("abort", close);

        try {
          for (;;) {
            const rows = listJobLogsAfter(db, id, lastSeq, BACKLOG_PAGE_SIZE);
            if (rows.length === 0) {
              break;
            }
            for (const row of rows) {
              writeEntry({
                jobId: id,
                seq: row.seq,
                stream: row.stream as JobLogStream,
                chunk: row.chunk,
                createdAt: row.createdAt,
              });
            }
            if (rows.length < BACKLOG_PAGE_SIZE) {
              break;
            }
          }
        } catch {
          // The stream is already open; closing makes EventSource reconnect and
          // replay from the last id it received.
          close();
          return;
        }

        replaying = false;
        for (const entry of buffered.sort((left, right) => left.seq - right.seq)) {
          writeEntry(entry);
        }
        buffered.length = 0;

        const current = getJob(db, id);
        if (endPending || current === undefined || !isActiveStatus(current.status)) {
          finish();
          return;
        }

        heartbeat = setInterval(() => send(SSE_HEARTBEAT), SSE_HEARTBEAT_MS);
        heartbeat.unref?.();
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, { headers: SSE_HEADERS });
  } catch (error) {
    return toErrorResponse(error);
  }
}

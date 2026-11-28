import type { JobLogEntry } from "./bus";

/** Keeps proxies and browsers from closing an otherwise idle stream. */
export const SSE_HEARTBEAT_MS = 15_000;

export const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export const SSE_HEARTBEAT = ": ping\n\n";
export const SSE_END = "event: end\ndata: {}\n\n";

/** One persisted chunk as an SSE `log` event with a reconnectable id. */
export function formatSseLogEvent(entry: JobLogEntry): string {
  const data = JSON.stringify({
    seq: entry.seq,
    stream: entry.stream,
    chunk: entry.chunk,
    createdAt: entry.createdAt,
  });

  return `id: ${entry.seq}\nevent: log\ndata: ${data}\n\n`;
}

function parseSeq(value: string | null): number | undefined {
  if (value === null || value.trim() === "") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Resolves the resume point for a stream. `Last-Event-ID` is what EventSource
 * sends automatically on reconnect; `?after` is the manual fallback.
 */
export function parseAfterSeq(lastEventId: string | null, after: string | null): number {
  return parseSeq(lastEventId) ?? parseSeq(after) ?? 0;
}

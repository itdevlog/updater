"use client";

import { ArrowDownToLine } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { JobStatus } from "@/lib/domain/job";
import { renderAnsiToHtml } from "@/lib/jobs/ansi";
import { useI18n } from "@/lib/i18n/client";

type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

/** Give up after this many consecutive failed reconnects (e.g. 404/401). */
const MAX_CONSECUTIVE_ERRORS = 5;

export interface JobLogViewerProps {
  jobId: string;
  status: JobStatus;
  logBytes: number;
  maxLogSeq: number;
}

interface LogPayload {
  seq: number;
  chunk: string;
}

function parseLogPayload(data: string): LogPayload | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const candidate = parsed as { seq?: unknown; chunk?: unknown };
    if (
      typeof candidate.seq !== "number" ||
      !Number.isSafeInteger(candidate.seq) ||
      candidate.seq < 1 ||
      typeof candidate.chunk !== "string"
    ) {
      return null;
    }
    return { seq: candidate.seq, chunk: candidate.chunk };
  } catch {
    return null;
  }
}

/**
 * Live job log over SSE. Backlog and reconnects are handled by the browser's
 * EventSource (`Last-Event-ID`); chunks are deduplicated by sequence number and
 * rendered through the ANSI HTML escaper. Autoscroll can be switched off while
 * the stream keeps running.
 */
export function JobLogViewer({ jobId, status, logBytes, maxLogSeq }: JobLogViewerProps) {
  const { t } = useI18n();
  const router = useRouter();
  const terminal = status !== "queued" && status !== "running";
  const logsExpired = maxLogSeq === 0 && logBytes > 0;
  const canStream = !logsExpired && (!terminal || maxLogSeq > 0);

  const [chunks, setChunks] = useState<string[]>([]);
  const [connection, setConnection] = useState<ConnectionState>(
    canStream ? "connecting" : "closed",
  );
  const [ended, setEnded] = useState(!canStream);
  const [autoscroll, setAutoscroll] = useState(true);
  const lastSeq = useRef(0);
  const errorCount = useRef(0);
  const refreshedJob = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!canStream) {
      return;
    }

    lastSeq.current = 0;
    errorCount.current = 0;

    const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/logs`);

    source.onopen = () => {
      errorCount.current = 0;
      setConnection("open");
    };

    const handleLog = (event: Event) => {
      const payload = parseLogPayload((event as MessageEvent<string>).data);
      if (payload === null || payload.seq <= lastSeq.current) {
        return;
      }
      lastSeq.current = payload.seq;
      setChunks((current) => [...current, payload.chunk]);
    };

    const handleEnd = () => {
      setEnded(true);
      setConnection("closed");
      source.close();

      // The log is now final: refresh the server-rendered status, duration,
      // error and action buttons exactly once per job. The log stays mounted
      // because this component's keys/props do not change.
      if (refreshedJob.current !== jobId) {
        refreshedJob.current = jobId;
        router.refresh();
      }
    };

    source.addEventListener("log", handleLog);
    source.addEventListener("end", handleEnd);
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        setConnection("closed");
        return;
      }

      errorCount.current += 1;
      if (errorCount.current >= MAX_CONSECUTIVE_ERRORS) {
        source.close();
        setConnection("closed");
        return;
      }

      setConnection("reconnecting");
    };

    return () => {
      source.removeEventListener("log", handleLog);
      source.removeEventListener("end", handleEnd);
      source.close();
    };
  }, [canStream, jobId, router]);

  useEffect(() => {
    if (!autoscroll) {
      return;
    }
    const element = scrollRef.current;
    if (element !== null) {
      element.scrollTop = element.scrollHeight;
    }
  }, [autoscroll, chunks]);

  const text = useMemo(() => chunks.join(""), [chunks]);
  const html = useMemo(() => renderAnsiToHtml(text), [text]);

  const connectionLabel = logsExpired
    ? t("jobs.log.expired")
    : ended
      ? t("jobs.log.finished")
      : connection === "open"
        ? t("jobs.log.live")
        : t(`jobs.log.${connection}`);

  const dotClass =
    connection === "open"
      ? "bg-emerald-500"
      : connection === "connecting" || connection === "reconnecting"
        ? "bg-amber-500"
        : "bg-muted-foreground";

  const emptyText = logsExpired
    ? t("jobs.log.expired")
    : terminal
      ? t("jobs.log.empty")
      : t("jobs.log.waiting");

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-2 text-xs" aria-live="polite">
          <span className={`size-2 rounded-full ${dotClass}`} aria-hidden="true" />
          <span className={ended ? "text-muted-foreground" : ""}>{connectionLabel}</span>
        </span>
        {!logsExpired ? (
          <Button
            aria-pressed={autoscroll}
            className="ml-auto"
            onClick={() => setAutoscroll((value) => !value)}
            size="sm"
            type="button"
            variant={autoscroll ? "secondary" : "outline"}
          >
            <ArrowDownToLine aria-hidden="true" />
            {t("jobs.log.autoscroll")}
          </Button>
        ) : null}
      </div>

      <div
        className="bg-muted/30 h-[28rem] overflow-auto rounded-lg border p-3 font-mono text-xs leading-relaxed"
        data-testid="job-log"
        ref={scrollRef}
      >
        {text === "" ? (
          <p className="text-muted-foreground">{emptyText}</p>
        ) : (
          <pre
            className="font-mono text-xs break-words whitespace-pre-wrap"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
    </div>
  );
}

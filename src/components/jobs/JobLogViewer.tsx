"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ansiToHtml, ansiToPlainText } from "@/lib/jobs/ansi";
import { JOB_STREAMS, type JobStream } from "@/lib/domain/job";
import {
  MAX_RENDERED_LOG_ENTRIES,
  describeInitialLogWindow,
  shouldAutoScrollToTail,
} from "@/lib/jobs/log-view";
import { useI18n } from "@/lib/i18n/client";

export interface JobLogEntryDto {
  seq: number;
  stream: string;
  chunk: string;
  createdAt: number;
}

export interface JobLogViewerProps {
  jobId: string;
  initialStatus: string;
  initialEntries: JobLogEntryDto[];
  initialHasEarlier: boolean;
  initialMaxSeq: number;
  logBytes: number;
}

type ConnectionState = "live" | "reconnecting" | "finished" | "offline";
type StreamFilter = "all" | JobStream;

export function JobLogViewer({
  jobId,
  initialStatus,
  initialEntries,
  initialHasEarlier,
  initialMaxSeq,
  logBytes,
}: JobLogViewerProps) {
  const { t } = useI18n();
  const router = useRouter();
  const initialFinished = isTerminal(initialStatus);
  const initialWindow = describeInitialLogWindow({
    status: initialStatus,
    entryCount: initialEntries.length,
    hasEarlierFromQuery: initialHasEarlier,
    logBytes,
  });
  const [entries, setEntries] = useState<JobLogEntryDto[]>(() =>
    initialEntries.slice(-MAX_RENDERED_LOG_ENTRIES),
  );
  const [connection, setConnection] = useState<ConnectionState>(
    initialFinished ? "finished" : "reconnecting",
  );
  const [status, setStatus] = useState(initialStatus);
  const [search, setSearch] = useState("");
  const [streamFilter, setStreamFilter] = useState<StreamFilter>("all");
  const [stick, setStick] = useState(true);
  const [newLines, setNewLines] = useState(0);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [hasEarlier, setHasEarlier] = useState(initialWindow.hasEarlier);
  const bounded = initialWindow.bounded;

  const viewport = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const maxSeq = useRef(initialMaxSeq);
  const statusRef = useRef(initialStatus);

  useEffect(() => {
    stickRef.current = stick;
  }, [stick]);

  useEffect(() => {
    if (!shouldAutoScrollToTail(stickRef.current, entries.length)) {
      return;
    }

    const element = viewport.current;
    if (element !== null) {
      element.scrollTop = element.scrollHeight;
    }
  }, [entries, connection, stick]);

  useEffect(() => {
    if (copyState !== "copied") {
      return;
    }

    const timer = setTimeout(() => setCopyState("idle"), 2_000);

    return () => clearTimeout(timer);
  }, [copyState]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    if (isTerminal(initialStatus)) {
      return;
    }

    const source = new EventSource(`/api/jobs/${jobId}/logs?after=${maxSeq.current}`);

    source.onopen = () => {
      setConnection("live");
    };

    source.addEventListener("log", (event) => {
      const entry = parseEntry(event);
      if (entry === null || entry.seq <= maxSeq.current) {
        return;
      }

      maxSeq.current = entry.seq;
      setEntries((current) => {
        const next = [...current, entry];
        if (next.length > MAX_RENDERED_LOG_ENTRIES) {
          setHasEarlier(true);
          return next.slice(-MAX_RENDERED_LOG_ENTRIES);
        }

        return next;
      });

      if (!stickRef.current) {
        setNewLines((count) => count + 1);
      }
    });

    source.addEventListener("end", () => {
      setStatus((current) => (isTerminal(current) ? current : "succeeded"));
      setConnection("finished");
      source.close();
      // Refresh the server-rendered job header so its status and elapsed time
      // finish together with the log stream.
      router.refresh();
    });

    source.addEventListener("overflow", () => {
      setConnection("reconnecting");
    });

    source.onerror = () => {
      setConnection(source.readyState === EventSource.CLOSED ? "offline" : "reconnecting");
      if (isTerminal(statusRef.current)) {
        setConnection("finished");
      }
    };

    return () => {
      source.close();
    };
  }, [initialStatus, jobId, router]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();

    return entries
      .filter((entry) => streamFilter === "all" || entry.stream === streamFilter)
      .filter(
        (entry) => query.length === 0 || ansiToPlainText(entry.chunk).toLowerCase().includes(query),
      )
      .slice(-MAX_RENDERED_LOG_ENTRIES);
  }, [entries, search, streamFilter]);

  function onScroll(): void {
    const element = viewport.current;
    if (element === null) {
      return;
    }

    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 24;
    if (nearBottom) {
      setStick(true);
      setNewLines(0);
    } else {
      setStick(false);
    }
  }

  function jumpToTail(): void {
    setStick(true);
    setNewLines(0);
    const element = viewport.current;
    if (element !== null) {
      element.scrollTop = element.scrollHeight;
    }
  }

  async function copyPlainText(): Promise<void> {
    const text = ansiToPlainText(entries.map((entry) => entry.chunk).join(""));

    try {
      if (navigator.clipboard === undefined) {
        setCopyState("error");
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }

  const logsExpired = describeInitialLogWindow({
    status,
    entryCount: entries.length,
    hasEarlierFromQuery: hasEarlier,
    logBytes,
  }).logsExpired;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <p
            aria-live="polite"
            className="text-muted-foreground flex items-center gap-2 text-sm"
            role="status"
          >
            <span
              aria-hidden="true"
              className={`inline-block size-2 rounded-full ${
                connection === "live"
                  ? "bg-emerald-500"
                  : connection === "finished"
                    ? "bg-muted-foreground"
                    : connection === "offline"
                      ? "bg-destructive"
                      : "bg-amber-500"
              }`}
            />
            {t(`jobs.log.connection.${connection}`)}
          </p>
          <div className="space-y-1">
            <Label htmlFor="job-log-search">{t("jobs.log.search")}</Label>
            <Input
              id="job-log-search"
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("jobs.log.searchPlaceholder")}
              type="search"
              value={search}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="job-log-stream">{t("jobs.log.streamFilter")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              id="job-log-stream"
              onChange={(event) => setStreamFilter(event.target.value as StreamFilter)}
              value={streamFilter}
            >
              <option value="all">{t("jobs.log.allStreams")}</option>
              {JOB_STREAMS.map((stream) => (
                <option key={stream} value={stream}>
                  {t(`jobs.log.${stream}`)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!stick && (
            <Button onClick={jumpToTail} size="sm" type="button" variant="outline">
              {t("jobs.log.jumpToTail")}
              {newLines > 0 ? ` (${t("jobs.log.newLines", { count: newLines })})` : ""}
            </Button>
          )}
          <Button onClick={copyPlainText} size="sm" type="button" variant="outline">
            {copyState === "copied"
              ? t("jobs.log.copied")
              : copyState === "error"
                ? t("jobs.log.copyError")
                : t("jobs.log.copy")}
          </Button>
          <Button
            render={<a download href={`/api/jobs/${jobId}/logs/download`} />}
            size="sm"
            variant="outline"
          >
            {t("jobs.log.download")}
          </Button>
        </div>
      </div>

      {(hasEarlier || bounded) && (
        <p className="text-muted-foreground text-xs" role="status">
          {t("jobs.log.truncated")}
        </p>
      )}

      <div
        aria-label={t("jobs.detail.logs")}
        className="bg-muted/40 h-[28rem] overflow-auto rounded-xl border p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap"
        onScroll={onScroll}
        ref={viewport}
        tabIndex={0}
      >
        {visible.length === 0 ? (
          <p className="text-muted-foreground font-sans">
            {logsExpired
              ? t("jobs.detail.logsExpired")
              : entries.length === 0
                ? connection === "live"
                  ? t("jobs.log.empty")
                  : t("jobs.log.loading")
                : t("jobs.log.filterEmpty")}
          </p>
        ) : (
          visible.map((entry) => (
            <span
              className={
                entry.stream === "stderr"
                  ? "text-destructive"
                  : entry.stream === "system"
                    ? "text-muted-foreground"
                    : undefined
              }
              dangerouslySetInnerHTML={{ __html: ansiToHtml(entry.chunk) }}
              key={entry.seq}
            />
          ))
        )}
      </div>
    </section>
  );
}

function parseEntry(event: Event): JobLogEntryDto | null {
  if (!("data" in event) || typeof event.data !== "string") {
    return null;
  }

  try {
    const parsed = JSON.parse(event.data) as Partial<JobLogEntryDto>;
    if (
      !Number.isInteger(parsed.seq) ||
      typeof parsed.stream !== "string" ||
      typeof parsed.chunk !== "string" ||
      typeof parsed.createdAt !== "number"
    ) {
      return null;
    }

    return {
      seq: parsed.seq as number,
      stream: parsed.stream,
      chunk: parsed.chunk,
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

function isTerminal(status: string): boolean {
  return ["succeeded", "failed", "interrupted", "cancelled"].includes(status);
}

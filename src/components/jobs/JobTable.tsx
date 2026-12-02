"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { JobElapsed, JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { JOB_KINDS, JOB_STATUSES, type JobResultItem } from "@/lib/domain/job";
import { useI18n } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/config";
import {
  batchResultsNeedAttention,
  jobItemStatusKey,
  jobResultNeedsAttention,
} from "@/lib/jobs/result-summary";
import type { BatchItemOutcomeView, JobViewRow } from "@/lib/views/jobs";
import { batchProgressShouldPoll } from "@/lib/views/jobs";
import type { BatchOutcome } from "@/lib/db/repositories/jobs";

export interface JobTableProps {
  rows: JobViewRow[];
  total: number;
  page: number;
  pageSize: 50 | 100;
  timezone: string;
  batchCounts?: Record<string, number>;
  batchItems?: JobResultItem[];
  batchOutcomeCounts?: Record<BatchOutcome, number>;
  batchItemOutcomes?: BatchItemOutcomeView[];
  batchHasWarnings?: boolean;
  filters: {
    status?: string;
    kind?: string;
    batchId?: string;
    serverId?: string;
  };
}

interface ApiJobBody {
  outcome?: string;
  job?: { id: string; status: string; cancelRequestedAt: number | null };
}

export function JobTable({
  rows,
  total,
  page,
  pageSize,
  timezone,
  batchCounts: wholeBatchCounts,
  batchItems: wholeBatchItems,
  batchOutcomeCounts,
  batchItemOutcomes,
  batchHasWarnings,
  filters,
}: JobTableProps) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const batchNeedsAttention = useMemo(() => {
    if (batchHasWarnings !== undefined) {
      return batchHasWarnings;
    }

    return batchResultsNeedAttention(rows.map((row) => row.result));
  }, [batchHasWarnings, rows]);
  const batchItems = useMemo(
    () => wholeBatchItems ?? rows.flatMap((row) => row.result?.items ?? []),
    [rows, wholeBatchItems],
  );
  const batchCounts = useMemo(() => {
    if (wholeBatchCounts !== undefined) {
      return Object.entries(wholeBatchCounts);
    }

    const counts = new Map<string, number>();

    for (const row of rows) {
      counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
    }

    return [...counts.entries()];
  }, [rows, wholeBatchCounts]);
  const pollBatch = batchProgressShouldPoll(
    filters.batchId,
    wholeBatchCounts === undefined ? rows.map((row) => row.status) : Object.keys(wholeBatchCounts),
  );

  useEffect(() => {
    if (!pollBatch) {
      return;
    }

    const timer = setInterval(() => router.refresh(), 5_000);

    return () => clearInterval(timer);
  }, [pollBatch, router]);

  return (
    <div className="space-y-4">
      <form
        action="/jobs"
        className="flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-end"
        method="get"
      >
        {filters.serverId !== undefined && (
          <input name="serverId" type="hidden" value={filters.serverId} />
        )}
        <div className="flex-1 space-y-1">
          <Label htmlFor="job-filter-batch">{t("jobs.filters.batch")}</Label>
          <Input
            defaultValue={filters.batchId ?? ""}
            id="job-filter-batch"
            name="batchId"
            placeholder={t("jobs.filters.batchPlaceholder")}
            type="search"
          />
        </div>
        <div className="space-y-1 sm:w-44">
          <Label htmlFor="job-filter-status">{t("jobs.filters.status")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={filters.status ?? ""}
            id="job-filter-status"
            name="status"
          >
            <option value="">{t("jobs.filters.allStatuses")}</option>
            {JOB_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`jobs.status.${status}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1 sm:w-44">
          <Label htmlFor="job-filter-kind">{t("jobs.filters.kind")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={filters.kind ?? ""}
            id="job-filter-kind"
            name="kind"
          >
            <option value="">{t("jobs.filters.allKinds")}</option>
            {JOB_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`jobs.kind.${kind}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1 sm:w-32">
          <Label htmlFor="job-filter-page-size">{t("jobs.pageSize")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={String(pageSize)}
            id="job-filter-page-size"
            name="pageSize"
          >
            <option value="50">50</option>
            <option value="100">100</option>
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="submit">{t("jobs.filters.apply")}</Button>
          <Button render={<Link href="/jobs" />} type="button" variant="outline">
            {t("jobs.filters.reset")}
          </Button>
        </div>
      </form>

      {filters.batchId !== undefined && filters.batchId.length > 0 && (
        <section className="space-y-3 rounded-xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium">{t("jobs.batch.title")}</h2>
              <p className="text-muted-foreground font-mono text-xs">{filters.batchId}</p>
            </div>
            <span className="text-muted-foreground text-sm">
              {t("jobs.count", { count: total })}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {batchCounts.map(([status, count]) => (
              <Badge key={status} variant="outline">
                {t(`jobs.status.${knownStatus(status)}`)}: {count}
              </Badge>
            ))}
          </div>

          {batchOutcomeCounts !== undefined && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t("jobs.batch.requestedOutcomes")}</h3>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(batchOutcomeCounts) as BatchOutcome[]).map((outcome) => (
                  <Badge key={outcome} variant={outcome === "failed" ? "destructive" : "outline"}>
                    {t(`serviceDetail.bulk.outcome.${outcome}`)}: {batchOutcomeCounts[outcome]}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {batchItemOutcomes !== undefined && batchItemOutcomes.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t("jobs.batch.perItemOutcomes")}</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("jobs.columns.service")}</TableHead>
                    <TableHead>{t("jobs.batch.outcome")}</TableHead>
                    <TableHead>{t("jobs.result.itemError")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {batchItemOutcomes.map((item) => (
                    <TableRow key={`${item.serviceId}-${item.outcome}`}>
                      <TableCell className="font-mono text-xs">{item.serviceId}</TableCell>
                      <TableCell>{t(`serviceDetail.bulk.outcome.${item.outcome}`)}</TableCell>
                      <TableCell className="max-w-96 text-xs whitespace-normal">
                        {item.errorMessage ?? item.errorCode ?? "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {batchNeedsAttention && (
            <Alert variant="destructive">
              <AlertDescription>{t("jobs.result.partialWarning")}</AlertDescription>
            </Alert>
          )}

          <details>
            <summary className="cursor-pointer text-sm font-medium">
              {t("jobs.batch.perItem")}
            </summary>
            {batchItems.length === 0 ? (
              <p className="text-muted-foreground mt-2 text-sm">{t("jobs.batch.noItems")}</p>
            ) : (
              <div className="mt-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("jobs.columns.service")}</TableHead>
                      <TableHead>{t("jobs.result.itemStatus")}</TableHead>
                      <TableHead>{t("jobs.result.itemError")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {batchItems.map((item, index) => (
                      <TableRow key={`${item.serviceId}-${index}`}>
                        <TableCell className="font-mono text-xs">{item.serviceId}</TableCell>
                        <TableCell>{t(jobItemStatusKey(item.status))}</TableCell>
                        <TableCell className="max-w-96 text-xs whitespace-normal">
                          {item.errorMessage ?? item.errorCode ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </details>
        </section>
      )}

      {rows.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
          {total === 0 ? t("jobs.empty") : t("jobs.filterEmpty")}
        </p>
      ) : (
        <Table>
          <TableCaption className="sr-only">{t("jobs.tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("jobs.columns.id")}</TableHead>
              <TableHead>{t("jobs.columns.kind")}</TableHead>
              <TableHead>{t("jobs.columns.server")}</TableHead>
              <TableHead>{t("jobs.columns.service")}</TableHead>
              <TableHead>{t("jobs.columns.status")}</TableHead>
              <TableHead>{t("jobs.columns.created")}</TableHead>
              <TableHead>{t("jobs.columns.duration")}</TableHead>
              <TableHead>{t("jobs.columns.result")}</TableHead>
              <TableHead className="text-right">{t("jobs.columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Link
                    className="font-mono text-xs underline-offset-4 hover:underline"
                    href={`/jobs/${row.id}`}
                  >
                    {row.id}
                  </Link>
                </TableCell>
                <TableCell>{t(`jobs.kind.${knownKind(row.kind)}`)}</TableCell>
                <TableCell>{row.serverName ?? row.serverId}</TableCell>
                <TableCell>{row.serviceName ?? row.serviceId ?? "—"}</TableCell>
                <TableCell>
                  <JobStatusBadge
                    cancelRequested={row.cancelRequestedAt !== null}
                    status={row.status}
                  />
                </TableCell>
                <TableCell className="text-xs">
                  {formatDate(row.createdAt, locale, timezone)}
                </TableCell>
                <TableCell>
                  {row.startedAt === null ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <JobElapsed
                      finishedAt={row.finishedAt}
                      startedAt={row.startedAt}
                      status={row.status}
                    />
                  )}
                </TableCell>
                <TableCell className="max-w-72 text-xs whitespace-normal">
                  {resultLabel(row, t)}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-2">
                    <Button render={<Link href={`/jobs/${row.id}`} />} size="sm" variant="ghost">
                      {t("jobs.actions.open")}
                    </Button>
                    <JobActions job={row} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <nav
        aria-label={t("jobs.pagination.pageOf", { page, pages })}
        className="flex items-center justify-between gap-2"
      >
        <span className="text-muted-foreground text-sm">
          {t("jobs.pagination.pageOf", { page, pages })}
        </span>
        <span className="flex gap-2">
          {page > 1 ? (
            <Button
              render={<Link href={jobsHref(filters, page - 1, pageSize)} />}
              size="sm"
              variant="outline"
            >
              {t("jobs.pagination.previous")}
            </Button>
          ) : (
            <Button disabled size="sm" variant="outline">
              {t("jobs.pagination.previous")}
            </Button>
          )}
          {page < pages ? (
            <Button
              render={<Link href={jobsHref(filters, page + 1, pageSize)} />}
              size="sm"
              variant="outline"
            >
              {t("jobs.pagination.next")}
            </Button>
          ) : (
            <Button disabled size="sm" variant="outline">
              {t("jobs.pagination.next")}
            </Button>
          )}
        </span>
      </nav>
    </div>
  );
}

export interface JobActionTarget {
  id: string;
  kind: string;
  status: string;
  serverId: string;
  serviceId: string | null;
  cancelRequestedAt: number | null;
}

/**
 * Cancellation follows the domain policy: queued jobs of every kind are
 * cancellable, running apply is not, and running read-only jobs only receive a
 * cancellation request. Apply retries require a new preview.
 */
export function JobActions({ job }: { job: JobActionTarget }) {
  const { t } = useI18n();
  const router = useRouter();
  const [override, setOverride] = useState<{
    status: string;
    cancelRequestedAt: number | null;
  } | null>(null);
  const [busy, setBusy] = useState<"cancel" | "retry" | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ key: string; jobId?: string } | null>(null);

  const status = override?.status ?? job.status;
  const cancelRequestedAt = override?.cancelRequestedAt ?? job.cancelRequestedAt;
  const terminal = isTerminal(status);
  const apply = isApply(job.kind);
  const canCancel = !terminal && (status === "queued" || (status === "running" && !apply));
  const cancelReason = apply && status === "running" ? t("jobs.cancel.runningApply") : null;

  async function cancel(): Promise<void> {
    setBusy("cancel");
    setErrorKey(null);
    setNotice(null);

    try {
      const response = await fetch(`/api/jobs/${job.id}/cancel`, { method: "POST" });
      if (!response.ok) {
        const code = await readErrorCode(response);
        setErrorKey(code === undefined ? "jobs.cancel.error" : `errors.${code}`);
        return;
      }

      const body = (await response.json()) as ApiJobBody;
      if (body.job !== undefined) {
        setOverride({
          status: body.job.status,
          cancelRequestedAt: body.job.cancelRequestedAt,
        });
      }
      router.refresh();
    } catch {
      setErrorKey("jobs.cancel.error");
    } finally {
      setBusy(null);
    }
  }

  async function retry(): Promise<void> {
    setBusy("retry");
    setErrorKey(null);
    setNotice(null);

    try {
      const response = await fetch(`/api/jobs/${job.id}/retry`, { method: "POST" });
      if (!response.ok) {
        const code = await readErrorCode(response);
        setErrorKey(code === undefined ? "jobs.retry.error" : `errors.${code}`);
        return;
      }

      const body = (await response.json()) as ApiJobBody;
      if (body.outcome === "duplicate") {
        setNotice({
          key: "jobs.retry.duplicate",
          ...(body.job === undefined ? {} : { jobId: body.job.id }),
        });
        return;
      }

      if (body.job !== undefined) {
        router.push(`/jobs/${body.job.id}`);
      }
      router.refresh();
    } catch {
      setErrorKey("jobs.retry.error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <span className="flex gap-1">
        {!terminal && (
          <Button
            disabled={!canCancel || busy !== null}
            onClick={cancel}
            size="sm"
            title={cancelReason ?? undefined}
            type="button"
            variant="outline"
          >
            {busy === "cancel" || cancelRequestedAt !== null
              ? t("jobs.actions.cancelling")
              : t("jobs.actions.cancel")}
          </Button>
        )}
        {cancelReason !== null && (
          <span className="text-muted-foreground max-w-48 text-right text-xs">{cancelReason}</span>
        )}
        {terminal && !apply && (
          <Button
            disabled={busy !== null}
            onClick={retry}
            size="sm"
            type="button"
            variant="outline"
          >
            {busy === "retry" ? t("jobs.actions.retrying") : t("jobs.actions.retry")}
          </Button>
        )}
        {terminal && apply && (
          <span className="text-muted-foreground max-w-64 text-right text-xs">
            {t("jobs.retry.newPreview")}
          </span>
        )}
      </span>
      {notice !== null && (
        <span className="text-muted-foreground max-w-64 text-right text-xs" role="status">
          {t(notice.key)}
          {notice.jobId === undefined ? null : (
            <>
              {" "}
              <Link className="underline underline-offset-4" href={`/jobs/${notice.jobId}`}>
                {t("jobs.retry.openExisting")}
              </Link>
            </>
          )}
        </span>
      )}
      {errorKey !== null && (
        <span className="text-destructive text-xs" role="alert">
          {t(errorKey)}
        </span>
      )}
    </div>
  );
}

function resultLabel(
  row: JobViewRow,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (row.errorCode !== null) {
    return t(`errors.${row.errorCode}`);
  }
  if (jobResultNeedsAttention(row.result)) {
    return t("jobs.batch.warning");
  }
  if (row.result?.remoteChange !== undefined) {
    return `${t("jobs.result.remoteChange")}: ${t(
      `jobs.result.remoteChange.${row.result.remoteChange}`,
    )}`;
  }

  return "—";
}

function knownStatus(status: string): string {
  return JOB_STATUSES.includes(status as (typeof JOB_STATUSES)[number]) ? status : "unknown";
}

function knownKind(kind: string): string {
  return JOB_KINDS.includes(kind as (typeof JOB_KINDS)[number]) ? kind : "check";
}

function isApply(kind: string): boolean {
  return kind === "apply" || kind === "apt_apply";
}

function isTerminal(status: string): boolean {
  return ["succeeded", "failed", "interrupted", "cancelled"].includes(status);
}

function jobsHref(filters: JobTableProps["filters"], page: number, pageSize: 50 | 100): string {
  const params = new URLSearchParams();
  if (filters.status !== undefined) params.set("status", filters.status);
  if (filters.kind !== undefined) params.set("kind", filters.kind);
  if (filters.batchId !== undefined) params.set("batchId", filters.batchId);
  if (filters.serverId !== undefined) params.set("serverId", filters.serverId);
  params.set("page", String(page));
  params.set("pageSize", String(pageSize));

  return `/jobs?${params.toString()}`;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return typeof body.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

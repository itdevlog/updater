"use client";

import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { JobElapsed, JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { useTableRefresh } from "@/components/table/useTableRefresh";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { jobResultNeedsAttention } from "@/lib/jobs/result-summary";
import type { JobDto } from "@/lib/jobs/serialize";
import {
  JOB_KIND_FILTERS,
  JOB_STATUS_FILTERS,
  serverDetailFormFields,
  serverDetailHref,
  tableRefreshSignature,
  tableStateMessageKey,
  tableStateRetryKey,
  type ServerDetailQuery,
} from "@/lib/views/server-detail-state";

export interface ServerJobTableProps {
  serverId: string;
  jobs: JobDto[];
  total: number;
  registryTotal: number;
  page: number;
  pageSize: number;
  query: ServerDetailQuery;
  timezone: string;
  initialLoading?: boolean;
}

interface JobsResponse {
  jobs: JobDto[];
  total: number;
}

interface JobsData {
  jobs: JobDto[];
  total: number;
}

export function ServerJobTable({
  serverId,
  jobs,
  total,
  registryTotal,
  page,
  pageSize,
  query,
  timezone,
  initialLoading = false,
}: ServerJobTableProps) {
  const { t, locale } = useI18n();
  const fallback: JobsData = { jobs, total };
  const signature = tableRefreshSignature(
    [page, query.jobStatus, query.jobKind, total, registryTotal],
    jobs,
  );
  const { data, state, refreshing, refresh } = useTableRefresh({
    signature,
    fallback,
    total: (value) => value.total,
    registryTotal: () => registryTotal,
    filterActive: query.jobStatus !== "all" || query.jobKind !== "all",
    initialLoading,
    load: async () => {
      const params = new URLSearchParams({
        serverId,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (query.jobStatus !== "all") params.set("status", query.jobStatus);
      if (query.jobKind !== "all") params.set("kind", query.jobKind);
      const response = await fetch(`/api/jobs?${params.toString()}`, { cache: "no-store" });

      if (!response.ok) {
        throw new Error("Could not refresh jobs");
      }

      return (await response.json()) as JobsResponse;
    },
  });
  const messageKey = tableStateMessageKey("history", state);

  return (
    <div className="space-y-4">
      <form
        action={`/servers/${serverId}`}
        className="flex flex-col gap-3 rounded-xl border p-3 lg:flex-row lg:items-end"
        method="get"
      >
        {serverDetailFormFields(query, "history", ["jobStatus", "jobKind"]).map((field) => (
          <input key={field.name} name={field.name} type="hidden" value={field.value} />
        ))}
        <div className="space-y-1 lg:w-48">
          <Label htmlFor="history-filter-status">{t("serverDetail.history.filter.status")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={query.jobStatus}
            id="history-filter-status"
            name="jobStatus"
          >
            {JOB_STATUS_FILTERS.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? t("jobs.filters.allStatuses") : t(`jobs.status.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1 lg:w-48">
          <Label htmlFor="history-filter-kind">{t("serverDetail.history.filter.kind")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={query.jobKind}
            id="history-filter-kind"
            name="jobKind"
          >
            {JOB_KIND_FILTERS.map((value) => (
              <option key={value} value={value}>
                {value === "all" ? t("jobs.filters.allKinds") : t(`jobs.kind.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="submit">{t("serverDetail.history.filter.apply")}</Button>
          <Button
            render={
              <Link
                href={serverDetailHref(serverId, query, {
                  tab: "history",
                  jobStatus: "all",
                  jobKind: "all",
                  page: 1,
                })}
              />
            }
            type="button"
            variant="outline"
          >
            {t("serverDetail.history.filter.reset")}
          </Button>
        </div>
        <div className="flex flex-1 items-center justify-end gap-2">
          {refreshing && (
            <span className="text-muted-foreground text-xs" role="status">
              {t("serverDetail.history.refreshing")}
            </span>
          )}
          <Button disabled={refreshing} onClick={refresh} size="sm" type="button" variant="outline">
            <RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
            {t("serverDetail.history.refresh")}
          </Button>
        </div>
      </form>

      {state === "initial-loading" && (
        <div aria-label={t("serverDetail.history.loading")} className="space-y-2" role="status">
          <p className="text-muted-foreground text-sm">{t("serverDetail.history.loading")}</p>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}

      {state !== "ready" && state !== "initial-loading" && state !== "background-refresh" && (
        <Alert
          variant={state === "error" || state === "error-with-data" ? "destructive" : "default"}
        >
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t(messageKey ?? "serverDetail.history.error")}</span>
            {(state === "error" || state === "error-with-data") && (
              <Button onClick={refresh} size="sm" type="button" variant="outline">
                {t(tableStateRetryKey("history"))}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {data.jobs.length > 0 && (
        <Table>
          <TableCaption className="sr-only">{t("serverDetail.history.tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("serverDetail.history.columns.id")}</TableHead>
              <TableHead>{t("serverDetail.history.columns.kind")}</TableHead>
              <TableHead>{t("serverDetail.history.columns.status")}</TableHead>
              <TableHead>{t("serverDetail.history.columns.created")}</TableHead>
              <TableHead>{t("serverDetail.history.columns.duration")}</TableHead>
              <TableHead>{t("serverDetail.history.columns.result")}</TableHead>
              <TableHead className="text-right">
                {t("serverDetail.history.columns.actions")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.jobs.map((job) => (
              <TableRow key={job.id}>
                <TableCell>
                  <Link
                    className="font-mono text-xs underline-offset-4 hover:underline"
                    href={`/jobs/${job.id}`}
                  >
                    {job.id}
                  </Link>
                </TableCell>
                <TableCell>{t(`jobs.kind.${knownKind(job.kind)}`)}</TableCell>
                <TableCell>
                  <JobStatusBadge
                    cancelRequested={job.cancelRequestedAt !== null}
                    status={job.status}
                  />
                </TableCell>
                <TableCell className="text-xs">
                  {formatDateTime(job.createdAt, locale, timezone)}
                </TableCell>
                <TableCell>
                  <JobElapsed
                    finishedAt={job.finishedAt}
                    startedAt={job.startedAt}
                    status={job.status}
                  />
                </TableCell>
                <TableCell className="max-w-72 text-xs whitespace-normal">
                  {jobResultLabel(job, t)}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end">
                    <Button render={<Link href={`/jobs/${job.id}`} />} size="sm" variant="ghost">
                      {t("serverDetail.history.open")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function jobResultLabel(job: JobDto, t: (key: string) => string): string {
  if (job.errorCode !== null) {
    return t(`errors.${job.errorCode}`);
  }
  if (jobResultNeedsAttention(job.result)) {
    return t("jobs.batch.warning");
  }
  if (job.result?.remoteChange !== undefined) {
    return `${t("jobs.result.remoteChange")}: ${t(
      `jobs.result.remoteChange.${job.result.remoteChange}`,
    )}`;
  }

  return "—";
}

function knownKind(kind: string): string {
  return ["scan", "check", "apply", "apt_check", "apt_apply"].includes(kind) ? kind : "check";
}

"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { JobKind, JobStatus } from "@/lib/domain/job";
import { formatDuration, jobDuration } from "@/lib/jobs/format";
import type { JobBatchProgress, JobListFilter, JobViewRow } from "@/lib/views/jobs";
import { useI18n } from "@/lib/i18n/client";

import { JobStatusBadge } from "./JobStatusBadge";

const ALL = "__all__";

const STATUSES: readonly JobStatus[] = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
];

const KINDS: readonly JobKind[] = ["scan", "check", "apply", "apt_check", "apt_apply"];

export interface JobTableServer {
  id: string;
  name: string;
}

export interface JobTableProps {
  rows: JobViewRow[];
  total: number;
  page: number;
  limit: number;
  filter: JobListFilter;
  servers: JobTableServer[];
  batchProgress: JobBatchProgress | null;
}

function filterHref(filter: JobListFilter, page: number): string {
  const params = new URLSearchParams();
  if (filter.status !== undefined) params.set("status", filter.status);
  if (filter.kind !== undefined) params.set("kind", filter.kind);
  if (filter.serverId !== undefined) params.set("serverId", filter.serverId);
  if (filter.batchId !== undefined) params.set("batchId", filter.batchId);
  if (page > 1) params.set("page", String(page));

  const query = params.toString();
  return query === "" ? "/jobs" : `/jobs?${query}`;
}

export function JobTable({
  rows,
  total,
  page,
  limit,
  filter,
  servers,
  batchProgress,
}: JobTableProps) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    // Deliberately updated from timers, not during render: the server-rendered
    // elapsed time and the hydrated one then never disagree.
    const initial = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, []);

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }),
    [locale],
  );

  const pages = Math.max(1, Math.ceil(total / limit));
  const hasFilter =
    filter.status !== undefined ||
    filter.kind !== undefined ||
    filter.serverId !== undefined ||
    filter.batchId !== undefined;
  const finishedPercent =
    batchProgress !== null && batchProgress.total > 0
      ? Math.round((batchProgress.finished / batchProgress.total) * 100)
      : 0;

  const statusItems = [
    { label: t("jobs.filter.allStatuses"), value: ALL },
    ...STATUSES.map((value) => ({ label: t(`jobs.status.${value}`), value })),
  ];
  const kindItems = [
    { label: t("jobs.filter.allKinds"), value: ALL },
    ...KINDS.map((value) => ({ label: t(`jobs.kind.${value}`), value })),
  ];
  const serverItems = [
    { label: t("jobs.filter.allServers"), value: ALL },
    ...servers.map((server) => ({ label: server.name, value: server.id })),
  ];

  function navigate(next: JobListFilter, nextPage = 1): void {
    startTransition(() => {
      router.push(filterHref(next, nextPage));
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <Select
          items={statusItems}
          onValueChange={(value) =>
            navigate({
              ...filter,
              status: value === null || value === ALL ? undefined : (value as JobStatus),
            })
          }
          value={filter.status ?? ALL}
        >
          <SelectTrigger aria-label={t("jobs.filter.status")} className="w-full lg:w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statusItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={kindItems}
          onValueChange={(value) =>
            navigate({
              ...filter,
              kind: value === null || value === ALL ? undefined : (value as JobKind),
            })
          }
          value={filter.kind ?? ALL}
        >
          <SelectTrigger aria-label={t("jobs.filter.kind")} className="w-full lg:w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {kindItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={serverItems}
          onValueChange={(value) =>
            navigate({
              ...filter,
              serverId: value === null || value === ALL ? undefined : value,
            })
          }
          value={filter.serverId ?? ALL}
        >
          <SelectTrigger aria-label={t("jobs.filter.server")} className="w-full lg:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {serverItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <span className="text-muted-foreground text-sm lg:ml-auto">
          {t("jobs.count", { count: total })}
        </span>
      </div>

      {filter.batchId !== undefined ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2">
          <Badge variant="secondary">
            {t("jobs.batch.filter")}:{" "}
            <span className="font-mono text-xs">{filter.batchId.slice(0, 10)}</span>
          </Badge>
          {batchProgress !== null ? (
            <>
              <span className="bg-muted h-1.5 w-32 overflow-hidden rounded-full">
                <span
                  className="bg-primary block h-full rounded-full transition-[width]"
                  style={{ width: `${finishedPercent}%` }}
                />
              </span>
              <span className="text-muted-foreground text-xs">
                {t("jobs.batch.progress", {
                  finished: batchProgress.finished,
                  total: batchProgress.total,
                })}
              </span>
            </>
          ) : null}
          <Button
            aria-label={t("jobs.batch.clear")}
            className="ml-auto"
            onClick={() => navigate({ ...filter, batchId: undefined })}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("jobs.columns.id")}</TableHead>
              <TableHead>{t("jobs.columns.status")}</TableHead>
              <TableHead>{t("jobs.columns.kind")}</TableHead>
              <TableHead>{t("jobs.columns.server")}</TableHead>
              <TableHead>{t("jobs.columns.service")}</TableHead>
              <TableHead>{t("jobs.columns.created")}</TableHead>
              <TableHead>{t("jobs.columns.duration")}</TableHead>
              <TableHead>{t("jobs.columns.batch")}</TableHead>
              <TableHead className="text-right">{t("jobs.columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground py-8 text-center" colSpan={9}>
                  {hasFilter ? t("jobs.noResults") : t("jobs.empty")}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const durationMs =
                  row.finishedAt !== null
                    ? jobDuration(row.startedAt, row.finishedAt, row.finishedAt)
                    : now === null
                      ? null
                      : jobDuration(row.startedAt, null, now);
                const duration = durationMs === null ? "—" : formatDuration(durationMs, t);

                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Link
                        className="font-mono text-xs underline-offset-4 hover:underline"
                        href={`/jobs/${row.id}`}
                      >
                        {row.id.slice(0, 8)}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <JobStatusBadge status={row.status as JobStatus} />
                    </TableCell>
                    <TableCell>{t(`jobs.kind.${row.kind}`)}</TableCell>
                    <TableCell>{row.serverName ?? row.serverId.slice(0, 8)}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {row.serviceName ??
                        (row.serviceId === null ? "—" : row.serviceId.slice(0, 8))}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {dateFormatter.format(row.createdAt)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{duration}</TableCell>
                    <TableCell>
                      {row.batchId === null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <button
                          className="font-mono text-xs underline-offset-4 hover:underline"
                          onClick={() => navigate({ ...filter, batchId: row.batchId ?? undefined })}
                          type="button"
                        >
                          {row.batchProgress === null
                            ? row.batchId.slice(0, 8)
                            : t("jobs.batch.progress", {
                                finished: row.batchProgress.finished,
                                total: row.batchProgress.total,
                              })}
                        </button>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Link
                        className={buttonVariants({ size: "sm", variant: "outline" })}
                        href={`/jobs/${row.id}`}
                      >
                        {t("jobs.view")}
                      </Link>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-sm">{t("jobs.page", { page, pages })}</span>
        <span className="flex gap-2">
          <Button
            disabled={pending || page <= 1}
            onClick={() => navigate(filter, page - 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("jobs.previous")}
          </Button>
          <Button
            disabled={pending || page >= pages}
            onClick={() => navigate(filter, page + 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("jobs.next")}
          </Button>
        </span>
      </div>
    </div>
  );
}

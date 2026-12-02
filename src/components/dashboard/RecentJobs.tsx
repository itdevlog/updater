"use client";

import Link from "next/link";
import { JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { JobViewRow } from "@/lib/views/jobs";

export function RecentJobs({
  jobs,
  total = jobs.length,
  timezone,
}: {
  jobs: JobViewRow[];
  total?: number;
  timezone: string;
}) {
  const { t, locale } = useI18n();

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">
            {t("dashboard.recentJobs.title")}
          </h2>
          <p className="text-muted-foreground text-sm">{t("dashboard.recentJobs.description")}</p>
        </div>
        <Link className="text-sm underline underline-offset-4" href="/jobs">
          {t("dashboard.recentJobs.viewAll")}
        </Link>
      </div>

      {jobs.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
          {t("dashboard.recentJobs.empty")}
        </p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-muted-foreground text-xs font-medium">
              {t("dashboard.recentJobs.count", { count: total })}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {jobs.map((job) => (
                <li key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
                  <JobStatusBadge
                    cancelRequested={job.cancelRequestedAt !== null}
                    status={job.status}
                  />
                  <span className="text-sm font-medium">
                    {t(`jobs.kind.${knownKind(job.kind)}`)}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {job.serverName ?? job.serverId}
                    {job.serviceName === null ? "" : ` · ${job.serviceName}`}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {formatDateTime(job.createdAt, locale, timezone)}
                  </span>
                  <Link
                    className="ml-auto text-sm underline underline-offset-4"
                    href={`/jobs/${encodeURIComponent(job.id)}`}
                  >
                    {t("dashboard.recentJobs.open")}
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

function knownKind(value: string): string {
  return ["scan", "check", "apply", "apt_check", "apt_apply"].includes(value) ? value : "check";
}

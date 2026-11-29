import { ExternalLink } from "lucide-react";
import Link from "next/link";

import { JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { JobRow } from "@/lib/db/schema";
import type { JobStatus } from "@/lib/domain/job";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";
import { jobDuration } from "@/lib/jobs/format";

export interface ServerHistoryProps {
  serverId: string;
  jobs: JobRow[];
  locale: Locale;
}

/** Recent jobs for one server, linked to the shared job detail pages. */
export function ServerHistory({ serverId, jobs, locale }: ServerHistoryProps) {
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Link
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={`/jobs?serverId=${encodeURIComponent(serverId)}`}
        >
          <ExternalLink aria-hidden="true" />
          {t(locale, "servers.detail.jobs")}
        </Link>
      </div>

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t(locale, "history.columns.job")}</TableHead>
              <TableHead>{t(locale, "history.columns.status")}</TableHead>
              <TableHead>{t(locale, "history.columns.kind")}</TableHead>
              <TableHead>{t(locale, "history.columns.created")}</TableHead>
              <TableHead>{t(locale, "history.columns.duration")}</TableHead>
              <TableHead>{t(locale, "history.columns.logSize")}</TableHead>
              <TableHead className="text-right">{t(locale, "history.columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.length === 0 ? (
              <TableRow>
                <TableCell className="text-muted-foreground py-8 text-center" colSpan={7}>
                  {t(locale, "history.empty")}
                </TableCell>
              </TableRow>
            ) : (
              jobs.map((job) => {
                const duration = jobDuration(job.startedAt, job.finishedAt);

                return (
                  <TableRow key={job.id}>
                    <TableCell>
                      <Link
                        className="font-mono text-xs underline-offset-4 hover:underline"
                        href={`/jobs/${job.id}`}
                      >
                        {job.id.slice(0, 8)}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <JobStatusBadge status={job.status as JobStatus} />
                    </TableCell>
                    <TableCell>{t(locale, `jobs.kind.${job.kind}`)}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDateTime(job.createdAt, locale)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {duration === null ? "—" : formatDuration(duration, locale)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatBytes(job.logBytes, locale)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Link
                        className={buttonVariants({ size: "sm", variant: "outline" })}
                        href={`/jobs/${job.id}`}
                      >
                        {t(locale, "jobs.view")}
                      </Link>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

import { ExternalLink } from "lucide-react";
import Link from "next/link";

import { JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { JobStatus } from "@/lib/domain/job";
import { formatDateTime } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";
import type { JobViewRow } from "@/lib/views/overview";

export interface RecentJobsProps {
  jobs: JobViewRow[];
  locale: Locale;
  timeZone: string;
}

/** The newest jobs across all servers, linked to the shared jobs pages. */
export function RecentJobs({ jobs, locale, timeZone }: RecentJobsProps) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t(locale, "overview.recent.title")}</CardTitle>
        <CardAction>
          <Link className={buttonVariants({ size: "sm", variant: "outline" })} href="/jobs">
            <ExternalLink aria-hidden="true" />
            {t(locale, "overview.recent.open")}
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t(locale, "jobs.columns.id")}</TableHead>
                <TableHead>{t(locale, "jobs.columns.server")}</TableHead>
                <TableHead>{t(locale, "jobs.columns.kind")}</TableHead>
                <TableHead>{t(locale, "jobs.columns.status")}</TableHead>
                <TableHead>{t(locale, "jobs.columns.created")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.length === 0 ? (
                <TableRow>
                  <TableCell className="text-muted-foreground py-8 text-center" colSpan={5}>
                    {t(locale, "overview.recent.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                jobs.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell>
                      <Link
                        className="font-mono text-xs underline-offset-4 hover:underline"
                        href={`/jobs/${job.id}`}
                      >
                        {job.id.slice(0, 8)}
                      </Link>
                    </TableCell>
                    <TableCell>{job.serverName ?? "—"}</TableCell>
                    <TableCell>{t(locale, `jobs.kind.${job.kind}`)}</TableCell>
                    <TableCell>
                      <JobStatusBadge status={job.status as JobStatus} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDateTime(job.createdAt, locale, timeZone)}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

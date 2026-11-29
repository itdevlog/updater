import Link from "next/link";
import { notFound } from "next/navigation";

import { JobActions } from "@/components/jobs/JobActions";
import { JobLogViewer } from "@/components/jobs/JobLogViewer";
import { JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";
import { getMaxLogSeq } from "@/lib/db/repositories/logs";
import { getServer } from "@/lib/db/repositories/servers";
import { getServiceRow } from "@/lib/db/repositories/services";
import type { JobKind, JobStatus } from "@/lib/domain/job";
import { isBuildFailedApply } from "@/lib/domain/job";
import { formatDuration, jobDuration } from "@/lib/jobs/format";
import { getLocale, t } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

function DetailField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm break-words">{value}</dd>
    </div>
  );
}

export default async function JobDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const locale = await getLocale(db);
  const job = getJob(db, id);
  if (job === undefined) {
    notFound();
  }

  const server = getServer(db, job.serverId);
  const service = job.serviceId === null ? undefined : getServiceRow(db, job.serviceId);
  const maxLogSeq = getMaxLogSeq(db, id);
  const translate = (key: string) => t(locale, key);
  const dateFormatter = new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  });
  const formatTime = (value: number | null) => (value === null ? "—" : dateFormatter.format(value));
  const duration = jobDuration(job.startedAt, job.finishedAt);
  const errorTitle =
    job.errorCode === null ? t(locale, "jobs.detail.error") : t(locale, `errors.${job.errorCode}`);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <Link
            className="text-muted-foreground text-xs underline-offset-4 hover:underline"
            href="/jobs"
          >
            {t(locale, "jobs.detail.back")}
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-heading text-2xl font-semibold tracking-tight">
              {t(locale, "jobs.detail.title")}{" "}
              <span className="text-muted-foreground font-mono text-lg">{job.id.slice(0, 8)}</span>
            </h1>
            <JobStatusBadge status={job.status as JobStatus} />
          </div>
        </div>

        <JobActions jobId={job.id} kind={job.kind as JobKind} status={job.status as JobStatus} />
      </div>

      <Card>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <DetailField
              label={t(locale, "jobs.detail.kind")}
              value={t(locale, `jobs.kind.${job.kind}`)}
            />
            <DetailField
              label={t(locale, "jobs.detail.server")}
              value={server?.name ?? job.serverId.slice(0, 8)}
            />
            <DetailField
              label={t(locale, "jobs.detail.service")}
              value={service?.name ?? (job.serviceId === null ? "—" : job.serviceId.slice(0, 8))}
            />
            <DetailField
              label={t(locale, "jobs.detail.created")}
              value={formatTime(job.createdAt)}
            />
            <DetailField
              label={t(locale, "jobs.detail.started")}
              value={formatTime(job.startedAt)}
            />
            <DetailField
              label={t(locale, "jobs.detail.finished")}
              value={formatTime(job.finishedAt)}
            />
            <DetailField
              label={t(locale, "jobs.detail.duration")}
              value={duration === null ? "—" : formatDuration(duration, translate)}
            />
            <DetailField
              label={t(locale, "jobs.detail.createdBy")}
              value={t(locale, `jobs.createdBy.${job.createdBy}`)}
            />
            <DetailField
              label={t(locale, "jobs.detail.exitCode")}
              value={job.exitCode === null ? "—" : String(job.exitCode)}
            />
            <DetailField
              label={t(locale, "jobs.detail.batch")}
              value={
                job.batchId === null ? (
                  "—"
                ) : (
                  <Link
                    className="font-mono text-xs underline-offset-4 hover:underline"
                    href={`/jobs?batchId=${encodeURIComponent(job.batchId)}`}
                  >
                    {job.batchId.slice(0, 10)}
                  </Link>
                )
              }
            />
          </dl>
        </CardContent>
      </Card>

      {job.errorCode !== null || job.errorMessage !== null ? (
        <Alert variant="destructive">
          <AlertTitle>{errorTitle}</AlertTitle>
          {job.errorMessage !== null ? (
            <AlertDescription>
              <pre className="font-mono text-xs break-words whitespace-pre-wrap">
                {job.errorMessage}
              </pre>
            </AlertDescription>
          ) : null}
        </Alert>
      ) : null}

      {isBuildFailedApply(job.kind, job.errorCode) ? (
        <Alert variant="destructive">
          <AlertTitle>{t(locale, "jobs.detail.buildFailedFilesUpdated")}</AlertTitle>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t(locale, "jobs.log.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <JobLogViewer
            jobId={job.id}
            logBytes={job.logBytes}
            maxLogSeq={maxLogSeq}
            status={job.status as JobStatus}
          />
        </CardContent>
      </Card>
    </div>
  );
}

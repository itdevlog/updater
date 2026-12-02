import Link from "next/link";
import { notFound } from "next/navigation";
import { JobLogViewer } from "@/components/jobs/JobLogViewer";
import { JobActions } from "@/components/jobs/JobTable";
import { JobElapsed, JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";
import { getMaxLogSeq, hasJobLogsBefore, listJobLogsAfter } from "@/lib/db/repositories/logs";
import { getServer } from "@/lib/db/repositories/servers";
import { getServiceRow } from "@/lib/db/repositories/services";
import { getSettings } from "@/lib/db/repositories/settings";
import { formatDate, t } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import { MAX_RENDERED_LOG_ENTRIES } from "@/lib/jobs/log-view";
import {
  jobCountKey,
  jobItemStatusKey,
  jobPhaseKey,
  jobResultNeedsAttention,
} from "@/lib/jobs/result-summary";
import { toJobDto } from "@/lib/jobs/serialize";
import type { JobViewRow } from "@/lib/views/jobs";

export const dynamic = "force-dynamic";

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const job = getJob(db, id);

  if (job === undefined) {
    notFound();
  }

  const locale = await getLocale(db);
  const settings = getSettings(db);
  const server = getServer(db, job.serverId);
  const service = job.serviceId === null ? undefined : getServiceRow(db, job.serviceId);
  const view: JobViewRow = {
    ...toJobDto(job),
    serverName: server?.name ?? null,
    serviceName: service?.name ?? null,
  };
  const maxSeq = getMaxLogSeq(db, job.id);
  const startSeq = Math.max(0, maxSeq - MAX_RENDERED_LOG_ENTRIES);
  const initialEntries = listJobLogsAfter(db, job.id, startSeq, MAX_RENDERED_LOG_ENTRIES).map(
    (row) => ({
      seq: row.seq,
      stream: row.stream,
      chunk: row.chunk,
      createdAt: row.createdAt,
    }),
  );
  const initialHasEarlier = hasJobLogsBefore(db, job.id, startSeq + 1);
  const result = view.result;
  const warning = jobResultNeedsAttention(result);

  return (
    <section className="space-y-6">
      <div className="space-y-2">
        <Link
          className="text-muted-foreground text-sm underline-offset-4 hover:underline"
          href="/jobs"
        >
          ← {t(locale, "jobs.detail.back")}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t(locale, "jobs.detail.title", { id: job.id })}
            </h1>
            <p className="text-muted-foreground text-sm">{statusHint(job.status, locale)}</p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <JobStatusBadge cancelRequested={job.cancelRequestedAt !== null} status={job.status} />
            <JobActions job={view} />
          </div>
        </div>
      </div>

      {warning && (
        <Alert variant="destructive">
          <AlertDescription>{t(locale, "jobs.result.partialWarning")}</AlertDescription>
        </Alert>
      )}

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-sm font-medium">{t(locale, "jobs.detail.metadata")}</h2>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <Meta label={t(locale, "jobs.detail.kind")} value={t(locale, kindKey(job.kind))} />
          <Meta label={t(locale, "jobs.detail.server")} value={view.serverName ?? job.serverId} />
          <Meta
            label={t(locale, "jobs.detail.service")}
            value={view.serviceName ?? job.serviceId ?? "—"}
          />
          <Meta
            label={t(locale, "jobs.detail.created")}
            value={formatDate(job.createdAt, locale, settings.timezone)}
          />
          <Meta
            label={t(locale, "jobs.detail.started")}
            value={
              job.startedAt === null ? "—" : formatDate(job.startedAt, locale, settings.timezone)
            }
          />
          <Meta
            label={t(locale, "jobs.detail.finished")}
            value={
              job.finishedAt === null ? "—" : formatDate(job.finishedAt, locale, settings.timezone)
            }
          />
          <Meta
            label={t(locale, "jobs.detail.elapsed")}
            value={
              <JobElapsed
                finishedAt={job.finishedAt}
                startedAt={job.startedAt}
                status={job.status}
              />
            }
          />
          <Meta
            label={t(locale, "jobs.detail.phase")}
            value={result?.phase === undefined ? "—" : t(locale, jobPhaseKey(result.phase))}
          />
        </dl>
        {job.errorCode !== null && (
          <p className="text-destructive text-sm">
            {t(locale, "jobs.result.itemError")}: {t(locale, `errors.${job.errorCode}`)}
            {job.errorMessage === null ? "" : ` — ${job.errorMessage}`}
          </p>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-sm font-medium">{t(locale, "jobs.result.title")}</h2>
        {result === null ? (
          <p className="text-muted-foreground text-sm">{t(locale, "jobs.result.none")}</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">
                {t(locale, "jobs.result.remoteChange")}:{" "}
                {result.remoteChange === undefined
                  ? "—"
                  : t(locale, `jobs.result.remoteChange.${result.remoteChange}`)}
              </Badge>
              {result.counts !== undefined &&
                Object.entries(result.counts).map(([key, value]) => (
                  <Badge key={key} variant="outline">
                    {t(locale, jobCountKey(key))}: {value}
                  </Badge>
                ))}
            </div>

            {result.warnings !== undefined && result.warnings.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-sm font-medium">{t(locale, "jobs.result.warnings")}</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {result.warnings.map((warningText) => (
                    <li key={warningText}>{warningText}</li>
                  ))}
                </ul>
              </div>
            )}

            {result.recheck !== undefined && (
              <p className="text-sm">
                {t(locale, "jobs.result.recheck")}:{" "}
                {result.recheck.performed
                  ? result.recheck.ok === false
                    ? t(locale, "jobs.result.recheck.failed")
                    : t(locale, "jobs.result.recheck.ok")
                  : t(locale, "jobs.result.none")}
              </p>
            )}

            {result.items !== undefined && result.items.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium">{t(locale, "jobs.result.items")}</h3>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t(locale, "jobs.detail.service")}</TableHead>
                      <TableHead>{t(locale, "jobs.result.itemStatus")}</TableHead>
                      <TableHead>{t(locale, "jobs.result.itemError")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.items.map((item, index) => (
                      <TableRow key={`${item.serviceId}-${index}`}>
                        <TableCell className="font-mono text-xs">{item.serviceId}</TableCell>
                        <TableCell>{t(locale, jobItemStatusKey(item.status))}</TableCell>
                        <TableCell className="max-w-96 text-xs whitespace-normal">
                          {item.errorMessage ?? item.errorCode ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">{t(locale, "jobs.detail.logs")}</h2>
          <Button
            render={<a download href={`/api/jobs/${job.id}/logs/download`} />}
            size="sm"
            variant="outline"
          >
            {t(locale, "jobs.detail.download")}
          </Button>
        </div>
        <JobLogViewer
          initialEntries={initialEntries}
          initialHasEarlier={initialHasEarlier}
          initialMaxSeq={maxSeq}
          initialStatus={job.status}
          jobId={job.id}
          logBytes={job.logBytes}
        />
      </section>
    </section>
  );
}

function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function statusHint(status: string, locale: "ru" | "en"): string {
  if (status === "queued") {
    return t(locale, "jobs.detail.queued");
  }
  if (status === "running") {
    return t(locale, "jobs.detail.running");
  }

  return t(locale, "jobs.detail.finishedInfo");
}

function kindKey(kind: string): string {
  return ["scan", "check", "apply", "apt_check", "apt_apply"].includes(kind)
    ? `jobs.kind.${kind}`
    : "jobs.kind.check";
}

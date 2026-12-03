"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleHelp,
  KeyRound,
  LoaderCircle,
  PackageSearch,
  Radar,
  RefreshCw,
  Settings2,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { JobStatusBadge } from "@/components/jobs/JobStatusBadge";
import { formatDateTime, formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { JobDto } from "@/lib/jobs/serialize";
import { authMethodLabelKey } from "@/lib/servers/auth-form";
import type { ServerDto } from "@/lib/servers/types";
import type { HostKeyView } from "@/lib/views/server-detail-state";

export interface ServerHeaderProps {
  server: ServerDto;
  hostKey: HostKeyView;
  activeJobs: JobDto[];
  timezone: string;
  settingsHref: string;
}

type JobAction = "scan" | "check" | "apt_check";

export function ServerHeader({
  server,
  hostKey,
  activeJobs,
  timezone,
  settingsHref,
}: ServerHeaderProps) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState<JobAction | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ key: string; jobId?: string } | null>(null);

  useEffect(() => {
    if (activeJobs.length === 0) {
      return;
    }

    const timer = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(timer);
  }, [activeJobs.length, router]);

  const mismatch = hostKey.state === "mismatch";
  const busyReason =
    activeJobs.length > 0
      ? t("serverDetail.header.busyReason")
      : busy !== null
        ? t("serverDetail.header.requesting")
        : null;

  async function start(action: JobAction): Promise<void> {
    setBusy(action);
    setErrorKey(null);
    setNotice(null);

    const path =
      action === "scan"
        ? `/api/servers/${server.id}/scan`
        : action === "check"
          ? `/api/servers/${server.id}/check`
          : `/api/servers/${server.id}/apt/check`;

    try {
      const response = await fetch(path, { method: "POST" });

      if (!response.ok) {
        const code = await readErrorCode(response);
        setErrorKey(code === undefined ? "serverDetail.header.error" : `errors.${code}`);
        return;
      }

      const body = (await response.json()) as {
        outcome?: string;
        job?: { id: string };
      };

      if (body.outcome === "duplicate") {
        setNotice({
          key: "serverDetail.header.duplicate",
          ...(body.job === undefined ? {} : { jobId: body.job.id }),
        });
        return;
      }

      setNotice({
        key: "serverDetail.header.queuedNotice",
        ...(body.job === undefined ? {} : { jobId: body.job.id }),
      });
      router.refresh();
    } catch {
      setErrorKey("serverDetail.header.error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{server.name}</h1>
            <Badge variant={statusBadgeVariant(server.status, mismatch)}>
              {statusIcon(server.status, mismatch)}
              {mismatch ? t("serverDetail.status.mismatch") : t(statusKey(server.status))}
            </Badge>
            <Badge variant={hostKey.state === "confirmed" ? "outline" : "secondary"}>
              <KeyRound aria-hidden="true" />
              {t(`serverDetail.hostKey.${hostKey.state}`)}
            </Badge>
            <Badge variant="outline">{t(authMethodLabelKey(server.authMethod))}</Badge>
          </div>
          <p className="text-muted-foreground font-mono text-sm">
            {server.username}@{server.host}:{server.port}
          </p>
          <dl className="text-muted-foreground grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <Detail label={t("serverDetail.header.connection")}>
              {t(statusKey(server.status))}
            </Detail>
            <Detail label={t("serverDetail.header.os")}>
              {[server.osName, server.osVersion].filter(Boolean).join(" ") || "—"}
            </Detail>
            <Detail label={t("serverDetail.header.docker")}>
              {server.dockerVersion ?? t("serverDetail.header.notDetected")}
            </Detail>
            <Detail label={t("serverDetail.header.compose")}>
              {server.composeVersion ?? t("serverDetail.header.notDetected")}
            </Detail>
            <Detail label={t("serverDetail.header.lastAttempt")}>
              {formatDateTime(server.lastCheckAt, locale, timezone)}
            </Detail>
            <Detail label={t("serverDetail.header.lastSuccess")}>
              {formatDateTime(server.lastSuccessfulCheckAt, locale, timezone)}
            </Detail>
            <Detail label={t("serverDetail.header.lastAptAttempt")}>
              {formatDateTime(server.lastAptCheckAt, locale, timezone)}
            </Detail>
            <Detail label={t("serverDetail.header.tags")}>
              {server.tags.length === 0 ? "—" : server.tags.join(", ")}
            </Detail>
          </dl>
        </div>

        <div className="flex flex-col items-start gap-2 lg:items-end">
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label={t("serverDetail.header.actions")}
          >
            <Button
              disabled={activeJobs.length > 0 || busy !== null}
              onClick={() => start("scan")}
              type="button"
              variant="outline"
            >
              {busy === "scan" ? (
                <LoaderCircle aria-hidden="true" className="animate-spin" />
              ) : (
                <Radar aria-hidden="true" />
              )}
              {t("serverDetail.header.scan")}
            </Button>
            <Button
              disabled={activeJobs.length > 0 || busy !== null}
              onClick={() => start("check")}
              type="button"
              variant="outline"
            >
              {busy === "check" ? (
                <RefreshCw aria-hidden="true" className="animate-spin" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
              {t("serverDetail.header.check")}
            </Button>
            <Button
              disabled={activeJobs.length > 0 || busy !== null}
              onClick={() => start("apt_check")}
              type="button"
              variant="outline"
            >
              {busy === "apt_check" ? (
                <LoaderCircle aria-hidden="true" className="animate-spin" />
              ) : (
                <PackageSearch aria-hidden="true" />
              )}
              {t("serverDetail.header.aptCheck")}
            </Button>
            <Button render={<Link href={settingsHref} />} type="button" variant="secondary">
              <Settings2 aria-hidden="true" />
              {t("serverDetail.header.settings")}
            </Button>
          </div>
          {busyReason !== null && (
            <p className="text-muted-foreground max-w-sm text-right text-xs" role="status">
              {busyReason}
            </p>
          )}
          {notice !== null && (
            <p className="text-muted-foreground max-w-sm text-right text-xs" role="status">
              {t(notice.key)}
              {notice.jobId === undefined ? null : (
                <>
                  {" "}
                  <Link className="underline underline-offset-4" href={`/jobs/${notice.jobId}`}>
                    {t("serverDetail.header.openJob")}
                  </Link>
                </>
              )}
            </p>
          )}
          {errorKey !== null && (
            <p className="text-destructive max-w-sm text-right text-xs" role="alert">
              {t(errorKey)}
            </p>
          )}
        </div>
      </div>

      {mismatch && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t("serverDetail.hostKey.mismatchTitle")}</AlertTitle>
          <AlertDescription>
            <span className="block">{t("serverDetail.hostKey.mismatchDescription")}</span>
            <Button
              className="mt-2"
              render={<Link href={settingsHref} />}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("serverDetail.hostKey.rotateAction")}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {hostKey.state === "unconfirmed" && (
        <Alert>
          <KeyRound aria-hidden="true" />
          <AlertTitle>{t("serverDetail.hostKey.unconfirmedTitle")}</AlertTitle>
          <AlertDescription>
            <span className="block">{t("serverDetail.hostKey.unconfirmedDescription")}</span>
            <Button
              className="mt-2"
              render={<Link href={settingsHref} />}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("serverDetail.hostKey.confirmAction")}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {activeJobs.length > 0 && (
        <section aria-labelledby="server-active-jobs" className="space-y-2 rounded-xl border p-4">
          <h2 className="text-sm font-medium" id="server-active-jobs">
            {t("serverDetail.header.activeJobs")}
          </h2>
          <ul className="space-y-2">
            {activeJobs.map((job) => (
              <ActiveJob key={job.id} job={job} timezone={timezone} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ActiveJob({ job, timezone }: { job: JobDto; timezone: string }) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const active = job.finishedAt === null;

  useEffect(() => {
    if (!active) {
      return;
    }

    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);

  const start = job.startedAt ?? job.createdAt;
  const end = job.finishedAt ?? now;
  const phase = job.result?.phase;

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <Link
        className="font-mono text-xs underline-offset-4 hover:underline"
        href={`/jobs/${job.id}`}
      >
        {job.id}
      </Link>
      <JobStatusBadge cancelRequested={job.cancelRequestedAt !== null} status={job.status} />
      <span className="text-muted-foreground text-xs">
        {t("serverDetail.header.elapsed")}: {formatDuration(Math.max(0, end - start), locale)}
      </span>
      <span className="text-muted-foreground text-xs">
        {t("serverDetail.header.phase")}:{" "}
        {phase === undefined
          ? t("serverDetail.header.phaseUnknown")
          : t(`jobs.result.phase.${phase}`)}
      </span>
      <span className="text-muted-foreground text-xs">
        {formatDateTime(job.createdAt, locale, timezone)}
      </span>
    </li>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-1">
      <dt className="shrink-0">{label}:</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </div>
  );
}

function statusKey(status: string): string {
  return status === "online" || status === "offline"
    ? `servers.status.${status}`
    : "servers.status.unknown";
}

function statusBadgeVariant(
  status: string,
  mismatch: boolean,
): "default" | "destructive" | "secondary" {
  if (mismatch || status === "offline") {
    return "destructive";
  }
  if (status === "online") {
    return "default";
  }

  return "secondary";
}

function statusIcon(status: string, mismatch: boolean) {
  if (mismatch) {
    return <TriangleAlert aria-hidden="true" />;
  }
  if (status === "online") {
    return <CheckCircle2 aria-hidden="true" />;
  }
  if (status === "offline") {
    return <XCircle aria-hidden="true" />;
  }

  return <CircleHelp aria-hidden="true" />;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return typeof body.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

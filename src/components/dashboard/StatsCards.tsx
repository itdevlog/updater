"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { summarizeCheckAllResponse, type CheckAllSummary } from "@/lib/views/check-all-state";
import type { OverviewCounts } from "@/lib/views/overview";

export function StatsCards({
  data,
  timezone,
}: {
  data: { counts: OverviewCounts; lastSuccessfulCheck: number | null };
  timezone: string;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [summary, setSummary] = useState<CheckAllSummary | null>(null);

  async function checkAll() {
    setBusy(true);
    setErrorKey(null);
    setSummary(null);

    try {
      const response = await fetch("/api/servers/check-all", { method: "POST" });
      if (!response.ok) {
        setErrorKey(await errorKeyFor(response, "dashboard.checkAll.error"));
        return;
      }

      const body = (await response.json()) as unknown;
      setSummary(summarizeCheckAllResponse(body));
      router.refresh();
    } catch {
      setErrorKey("dashboard.checkAll.error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <section aria-label={t("dashboard.quickActions.title")} className="space-y-2">
        <h2 className="text-sm font-medium">{t("dashboard.quickActions.title")}</h2>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={checkAll} type="button">
            <RefreshCw aria-hidden="true" className={busy ? "animate-spin" : undefined} />
            {busy ? t("dashboard.quickActions.checking") : t("dashboard.quickActions.checkAll")}
          </Button>
          <Button render={<Link href="/servers" />} type="button" variant="outline">
            {t("dashboard.quickActions.addServer")}
          </Button>
          <Button
            render={<Link href="/services?updateStatus=update_available" />}
            type="button"
            variant="outline"
          >
            {t("dashboard.quickActions.viewUpdates")}
          </Button>
          <Button render={<Link href="/jobs" />} type="button" variant="outline">
            {t("dashboard.quickActions.openJobs")}
          </Button>
        </div>
      </section>

      {errorKey !== null && (
        <Alert aria-live="polite" variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      )}

      {summary !== null && (
        <Alert aria-live="polite">
          <AlertDescription className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-medium">{t("dashboard.checkAll.resultTitle")}</span>
              <span>
                {t("dashboard.checkAll.summary", {
                  created: summary.created,
                  failed: summary.failed,
                  skipped: summary.skipped,
                })}
              </span>
              <Link className="underline underline-offset-4" href="/jobs">
                {t("dashboard.quickActions.openJobs")}
              </Link>
            </div>
            {summary.failedServers.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-medium">{t("dashboard.checkAll.failedListTitle")}</p>
                <ul className="list-disc space-y-0.5 pl-5 text-xs">
                  {summary.failedServers.map((server, index) => (
                    <li key={`${server.serverName}:${index}`}>
                      {server.serverName}: {t(`errors.${server.code}`)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          hint={t("dashboard.stats.serverBreakdown", {
            offline: data.counts.serversOffline,
            online: data.counts.serversOnline,
            unknown: data.counts.serversUnknown,
          })}
          label={t("dashboard.stats.servers")}
          value={String(data.counts.servers)}
        />
        <StatCard
          hint={t("dashboard.stats.serviceBreakdown", {
            errors: data.counts.errors,
            unknown: data.counts.unknown,
            upToDate: data.counts.upToDate,
          })}
          label={t("dashboard.stats.services")}
          value={String(data.counts.services)}
        />
        <StatCard
          hint={t("dashboard.stats.updatesHint")}
          label={t("dashboard.stats.updates")}
          tone={data.counts.updates > 0 ? "warning" : "default"}
          value={String(data.counts.updates)}
        />
        <StatCard
          hint={
            data.counts.activeJobs > 0
              ? t("dashboard.stats.activeJobsHint")
              : t("dashboard.activeJobs.empty")
          }
          label={t("dashboard.stats.activeJobs")}
          value={String(data.counts.activeJobs)}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          hint={t("dashboard.stats.unknownHint")}
          label={t("dashboard.stats.unknownUpdates")}
          value={String(data.counts.unknown)}
        />
        <StatCard
          hint={t("dashboard.stats.upToDateHint")}
          label={t("dashboard.stats.upToDate")}
          value={String(data.counts.upToDate)}
        />
        <StatCard
          hint={t("dashboard.stats.errorsHint")}
          label={t("dashboard.stats.errors")}
          tone={data.counts.errors > 0 ? "danger" : "default"}
          value={String(data.counts.errors)}
        />
        <StatCard
          hint={t("dashboard.stats.lastSuccessfulCheckHint")}
          label={t("dashboard.stats.lastSuccessfulCheck")}
          value={formatDateTime(data.lastSuccessfulCheck, locale, timezone)}
        />
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "default" | "warning" | "danger";
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-muted-foreground text-xs font-medium">{label}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1">
        <p
          className={
            tone === "warning"
              ? "text-2xl font-semibold text-amber-600 dark:text-amber-400"
              : tone === "danger"
                ? "text-destructive text-2xl font-semibold"
                : "text-2xl font-semibold"
          }
        >
          {value}
        </p>
        <p className="text-muted-foreground text-xs">{hint}</p>
      </CardContent>
    </Card>
  );
}

async function errorKeyFor(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code === undefined ? fallback : `errors.${body.error.code}`;
  } catch {
    return fallback;
  }
}

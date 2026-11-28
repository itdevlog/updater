import Link from "next/link";
import { notFound } from "next/navigation";

import { ServerHistory } from "@/components/servers/ServerHistory";
import { ServiceActions } from "@/components/services/ServiceActions";
import { ServiceConfigEditor } from "@/components/services/ServiceConfigEditor";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { getServer } from "@/lib/db/repositories/servers";
import type { ServiceCheck } from "@/lib/db/repositories/checks";
import type { ServiceState, ServiceStatus } from "@/lib/domain/types";
import { formatDateTime, shortDigest } from "@/lib/format";
import { getLocale, t } from "@/lib/i18n/server";
import type { Locale } from "@/lib/i18n/config";
import { getServiceDetail } from "@/lib/views/service-detail";

export const dynamic = "force-dynamic";

function stateVariant(state: ServiceState): "default" | "secondary" | "destructive" | "outline" {
  switch (state) {
    case "enabled":
      return "default";
    case "missing":
      return "destructive";
    case "ignored":
      return "secondary";
    default:
      return "outline";
  }
}

function statusVariant(status: ServiceStatus): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "ok":
      return "default";
    case "update_available":
      return "secondary";
    case "error":
      return "destructive";
    default:
      return "outline";
  }
}

function versionText(value: string | null): string {
  if (value === null || value === "") {
    return "—";
  }
  if (/^(?:.*@)?sha(?:256|512):/i.test(value)) {
    return shortDigest(value);
  }
  return value;
}

function DetailField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm break-words">{value}</dd>
    </div>
  );
}

function ChecksTable({ checks, locale }: { checks: ServiceCheck[]; locale: Locale }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t(locale, "services.history.checkedAt")}</TableHead>
            <TableHead>{t(locale, "services.history.status")}</TableHead>
            <TableHead>{t(locale, "services.detail.currentVersion")}</TableHead>
            <TableHead>{t(locale, "services.detail.availableVersion")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {checks.length === 0 ? (
            <TableRow>
              <TableCell className="text-muted-foreground py-8 text-center" colSpan={4}>
                {t(locale, "services.detail.checks.empty")}
              </TableCell>
            </TableRow>
          ) : (
            checks.map((check) => (
              <TableRow key={check.id}>
                <TableCell className="text-muted-foreground">
                  {formatDateTime(check.checkedAt, locale)}
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant(check.status)}>
                    {t(locale, `services.status.${check.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground font-mono text-xs">
                  {versionText(check.currentVersion)}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {versionText(check.availableVersion)}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

export default async function ServiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const locale = await getLocale(db);
  const detail = await getServiceDetail(db, id);

  if (detail === null) {
    notFound();
  }

  const { service, checks, jobs } = detail;
  const server = getServer(db, service.serverId);
  const latestCheck = checks[0] ?? null;
  const hasDetails = latestCheck !== null && Object.keys(latestCheck.details).length > 0;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <Link
        className="text-muted-foreground inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline"
        href={`/servers/${encodeURIComponent(service.serverId)}?tab=services`}
      >
        {t(locale, "services.detail.back")}
      </Link>

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-heading text-2xl font-semibold tracking-tight">{service.name}</h1>
            <Badge variant="outline">{t(locale, `services.type.${service.type}`)}</Badge>
            <Badge variant={stateVariant(service.state)}>
              {t(locale, `services.state.${service.state}`)}
            </Badge>
            <Badge variant={statusVariant(service.status)}>
              {t(locale, `services.status.${service.status}`)}
            </Badge>
            {service.type === "container" ? (
              <Badge variant="secondary">{t(locale, "services.detail.monitoring")}</Badge>
            ) : null}
          </div>

          <p className="text-muted-foreground font-mono text-xs">{service.identifier}</p>
          <p className="text-muted-foreground text-sm">
            {t(locale, "services.detail.server")}:{" "}
            <Link
              className="text-foreground underline-offset-4 hover:underline"
              href={`/servers/${encodeURIComponent(service.serverId)}`}
            >
              {server?.name ?? service.serverId.slice(0, 8)}
            </Link>
          </p>
        </div>

        <ServiceActions service={service} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t(locale, "services.detail.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2">
              <DetailField
                label={t(locale, "services.detail.path")}
                value={
                  service.path === null ? (
                    "—"
                  ) : (
                    <span className="font-mono text-xs">{service.path}</span>
                  )
                }
              />
              <DetailField
                label={t(locale, "services.detail.identifier")}
                value={<span className="font-mono text-xs">{service.identifier}</span>}
              />
              <DetailField
                label={t(locale, "services.detail.currentVersion")}
                value={versionText(service.currentVersion)}
              />
              <DetailField
                label={t(locale, "services.detail.availableVersion")}
                value={versionText(service.availableVersion)}
              />
              <DetailField
                label={t(locale, "services.detail.lastChecked")}
                value={
                  service.lastCheckedAt === null
                    ? t(locale, "services.neverChecked")
                    : formatDateTime(service.lastCheckedAt, locale)
                }
              />
              <DetailField
                label={t(locale, "services.detail.applied")}
                value={
                  service.lastAppliedAt === null
                    ? "—"
                    : formatDateTime(service.lastAppliedAt, locale)
                }
              />
              <DetailField
                label={t(locale, "services.detail.lastError")}
                value={service.lastError ?? "—"}
              />
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t(locale, "services.detail.config")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ServiceConfigEditor service={service} />
          </CardContent>
        </Card>
      </div>

      {latestCheck !== null ? (
        <Card>
          <CardHeader>
            <CardTitle>{t(locale, "services.detail.details")}</CardTitle>
          </CardHeader>
          <CardContent>
            {hasDetails ? (
              <pre className="bg-muted overflow-x-auto rounded-lg p-3 font-mono text-xs">
                {JSON.stringify(latestCheck.details, null, 2)}
              </pre>
            ) : (
              <p className="text-muted-foreground text-sm">
                {t(locale, "services.detail.details.empty")}
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-2">
        <h2 className="font-heading text-lg font-medium">{t(locale, "services.detail.checks")}</h2>
        <ChecksTable checks={checks} locale={locale} />
      </section>

      <section className="space-y-2">
        <h2 className="font-heading text-lg font-medium">{t(locale, "services.detail.jobs")}</h2>
        <ServerHistory jobs={jobs} locale={locale} serverId={service.serverId} />
      </section>
    </div>
  );
}

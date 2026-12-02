import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { ServiceActions } from "@/components/services/ServiceActions";
import { ServiceConfigEditor } from "@/components/services/ServiceConfigEditor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { UpdaterError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import { summarizeCheckDetails } from "@/lib/views/check-details";
import {
  SERVICE_DETAIL_TABS,
  getServiceDetail,
  parseServiceDetailTab,
  serviceDetailTabHref,
  type ServiceDetail,
  type ServiceDetailTab,
} from "@/lib/views/service-detail";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

const TAB_LABEL_KEYS: Record<ServiceDetailTab, string> = {
  overview: "serviceDetail.tabs.overview",
  checks: "serviceDetail.tabs.checks",
  jobs: "serviceDetail.tabs.jobs",
};

const STATUS_KEYS: Record<string, string> = {
  ok: "serverDetail.services.status.noUpdates",
  update_available: "serverDetail.services.status.updateAvailable",
  unknown: "serverDetail.services.status.unknown",
  error: "serverDetail.services.status.error",
};

const STATE_VALUES = ["discovered", "enabled", "disabled", "ignored", "missing"] as const;
const TYPE_VALUES = ["compose", "git", "systemd", "container"] as const;

export default async function ServiceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const tab = parseServiceDetailTab(normalize(await searchParams).tab);
  const db = getDb();
  const locale = await getLocale(db);
  const timezone = getSettings(db).timezone;

  let detail: ServiceDetail;
  try {
    detail = await getServiceDetail(db, id);
  } catch (error) {
    if (error instanceof UpdaterError && error.code === "NOT_FOUND") {
      notFound();
    }
    throw error;
  }

  const service = detail.service;
  const stateKey = `serverDetail.services.state.${knownState(service.state)}`;
  const statusKey = STATUS_KEYS[service.status] ?? "serverDetail.services.status.unknown";

  return (
    <section className="space-y-6">
      <nav aria-label={t(locale, "serviceDetail.breadcrumb")} className="text-sm">
        <ol className="text-muted-foreground flex flex-wrap items-center gap-2">
          <li>
            <Link className="underline-offset-4 hover:underline" href="/servers">
              {t(locale, "nav.servers")}
            </Link>
          </li>
          <li aria-hidden="true">→</li>
          <li>
            <Link
              className="underline-offset-4 hover:underline"
              href={`/servers/${encodeURIComponent(detail.server.id)}`}
            >
              {detail.server.name}
            </Link>
          </li>
          <li aria-hidden="true">→</li>
          <li aria-current="page" className="text-foreground font-medium">
            {service.name}
          </li>
        </ol>
      </nav>

      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{service.name}</h1>
          <Badge variant={service.state === "missing" ? "destructive" : "outline"}>
            {t(locale, stateKey)}
          </Badge>
          <Badge variant={service.status === "error" ? "destructive" : "secondary"}>
            {t(locale, statusKey)}
          </Badge>
          <Badge variant="outline">
            {t(locale, `serverDetail.services.type.${knownType(service.type)}`)}
          </Badge>
        </div>

        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <DetailItem label={t(locale, "serviceDetail.header.server")}>
            <Link
              className="underline-offset-4 hover:underline"
              href={`/servers/${encodeURIComponent(detail.server.id)}`}
            >
              {detail.server.name}
            </Link>
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.path")}>
            <span className="font-mono text-xs">{service.path ?? "—"}</span>
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.version")}>
            {service.currentVersion === null
              ? "—"
              : `${service.currentVersion}${service.availableVersion === null ? "" : ` → ${service.availableVersion}`}`}
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.lastAttempt")}>
            {formatDateTime(service.lastCheckedAt, locale, timezone)}
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.lastSuccess")}>
            {formatDateTime(detail.lastSuccessfulCheckAt, locale, timezone)}
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.lastApplied")}>
            {formatDateTime(service.lastAppliedAt, locale, timezone)}
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.identifier")}>
            <span className="font-mono text-xs">{service.identifier}</span>
          </DetailItem>
          <DetailItem label={t(locale, "serviceDetail.header.lastError")}>
            {service.lastError ?? "—"}
          </DetailItem>
        </dl>
      </header>

      {!detail.eligibility.eligible && detail.eligibility.reasonKey !== null && (
        <Alert>
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>{t(locale, "serviceDetail.apply.ineligible")}</AlertTitle>
          <AlertDescription>{t(locale, detail.eligibility.reasonKey)}</AlertDescription>
        </Alert>
      )}

      <nav aria-label={t(locale, "serviceDetail.tabs.label")}>
        <ul className="bg-muted inline-flex max-w-full flex-wrap gap-1 rounded-lg p-1">
          {SERVICE_DETAIL_TABS.map((value) => {
            const active = tab === value;

            return (
              <li key={value}>
                <Link
                  aria-current={active ? "page" : undefined}
                  className={
                    active
                      ? "bg-background text-foreground inline-flex rounded-md px-3 py-1 text-sm font-medium shadow-sm"
                      : "text-muted-foreground hover:text-foreground inline-flex rounded-md px-3 py-1 text-sm"
                  }
                  href={serviceDetailTabHref(service.id, value)}
                >
                  {t(locale, TAB_LABEL_KEYS[value])}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {tab === "overview" && (
        <div className="space-y-4">
          <ServiceActions
            eligibility={detail.eligibility}
            lastSuccessfulCheckAt={detail.lastSuccessfulCheckAt}
            risks={detail.risks}
            serverName={detail.server.name}
            service={service}
            timezone={timezone}
          />
          <ServiceConfigEditor service={service} />
          <section className="space-y-2 rounded-xl border p-4">
            <h2 className="text-sm font-medium">{t(locale, "serviceDetail.apply.risk.title")}</h2>
            <ul className="text-muted-foreground list-disc pl-5 text-sm">
              {detail.risks.map((risk) => (
                <li key={risk.code}>{t(locale, risk.labelKey)}</li>
              ))}
            </ul>
          </section>
        </div>
      )}

      {tab === "checks" && (
        <section className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight">
              {t(locale, "serviceDetail.checks.title")}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t(locale, "serviceDetail.checks.description")}
            </p>
          </div>
          {detail.checks.length === 0 ? (
            <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
              {t(locale, "serviceDetail.checks.empty")}
            </p>
          ) : (
            <Table>
              <TableCaption className="sr-only">
                {t(locale, "serviceDetail.checks.tableCaption")}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(locale, "serviceDetail.checks.columns.checked")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.checks.columns.status")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.checks.columns.current")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.checks.columns.available")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.checks.columns.details")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.checks.map((check) => (
                  <TableRow key={check.id}>
                    <TableCell>{formatDateTime(check.checkedAt, locale, timezone)}</TableCell>
                    <TableCell>
                      {t(
                        locale,
                        STATUS_KEYS[check.status] ?? "serverDetail.services.status.unknown",
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {check.currentVersion ?? "—"}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {check.availableVersion ?? "—"}
                    </TableCell>
                    <TableCell className="align-top">
                      <CheckDetails details={check.details} locale={locale} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      )}

      {tab === "jobs" && (
        <section className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight">
              {t(locale, "serviceDetail.jobs.title")}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t(locale, "serviceDetail.jobs.description")}
            </p>
          </div>
          {detail.jobs.length === 0 ? (
            <p className="text-muted-foreground rounded-xl border p-8 text-center text-sm">
              {t(locale, "serviceDetail.jobs.empty")}
            </p>
          ) : (
            <Table>
              <TableCaption className="sr-only">
                {t(locale, "serviceDetail.jobs.tableCaption")}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(locale, "serviceDetail.jobs.columns.id")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.jobs.columns.kind")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.jobs.columns.status")}</TableHead>
                  <TableHead>{t(locale, "serviceDetail.jobs.columns.created")}</TableHead>
                  <TableHead className="text-right">
                    {t(locale, "serviceDetail.jobs.open")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.jobs.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell className="font-mono text-xs">{job.id}</TableCell>
                    <TableCell>{t(locale, `jobs.kind.${knownJobKind(job.kind)}`)}</TableCell>
                    <TableCell>{t(locale, `jobs.status.${knownJobStatus(job.status)}`)}</TableCell>
                    <TableCell>{formatDateTime(job.createdAt, locale, timezone)}</TableCell>
                    <TableCell className="text-right">
                      <Link
                        className="underline underline-offset-4"
                        href={`/jobs/${encodeURIComponent(job.id)}`}
                      >
                        {t(locale, "serviceDetail.jobs.open")}
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      )}
    </section>
  );
}

function CheckDetails({ details, locale }: { details: string; locale: Locale }) {
  const summary = summarizeCheckDetails(details);
  if (
    summary.entries.length === 0 &&
    summary.commits.length === 0 &&
    summary.images.length === 0 &&
    summary.warnings.length === 0
  ) {
    return <span className="text-muted-foreground">—</span>;
  }

  return (
    <details className="max-w-96 space-y-2 text-xs">
      <summary className="cursor-pointer font-medium">
        {t(locale, "serviceDetail.checks.details.open")}
      </summary>
      <div className="mt-2 space-y-3">
        {summary.entries.length > 0 && (
          <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-1">
            {summary.entries.map((entry) => (
              <div className="contents" key={entry.labelKey}>
                <dt className="text-muted-foreground">{t(locale, entry.labelKey)}</dt>
                <dd className="font-mono break-all whitespace-pre-wrap">{entry.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {summary.commits.length > 0 && (
          <div className="space-y-1">
            <h4 className="font-medium">{t(locale, "serviceDetail.checks.details.commits")}</h4>
            <ul className="space-y-1">
              {summary.commits.map((commit) => (
                <li className="font-mono break-all" key={`${commit.hash}-${commit.subject}`}>
                  {commit.hash} {commit.date === null ? "" : `· ${commit.date}`} · {commit.subject}
                </li>
              ))}
            </ul>
          </div>
        )}

        {summary.images.length > 0 && (
          <div className="space-y-1">
            <h4 className="font-medium">{t(locale, "serviceDetail.checks.details.images")}</h4>
            <ul className="space-y-1">
              {summary.images.map((image) => (
                <li className="space-y-0.5" key={image.image}>
                  <p className="font-mono break-all">{image.image}</p>
                  {image.status !== null && <p>{image.status}</p>}
                  {image.localDigest !== null && (
                    <p className="font-mono break-all">
                      {t(locale, "serviceDetail.checks.details.localDigest")}: {image.localDigest}
                    </p>
                  )}
                  {image.remoteDigest !== null && (
                    <p className="font-mono break-all">
                      {t(locale, "serviceDetail.checks.details.remoteDigest")}: {image.remoteDigest}
                      {image.remoteKind === null ? "" : ` (${image.remoteKind})`}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {summary.warnings.length > 0 && (
          <div className="space-y-1">
            <h4 className="font-medium">{t(locale, "serviceDetail.checks.details.warnings")}</h4>
            <ul className="list-disc space-y-1 pl-4">
              {summary.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        {summary.raw !== null && (
          <details>
            <summary className="text-muted-foreground cursor-pointer">
              {t(locale, "serviceDetail.checks.details.raw")}
            </summary>
            <pre className="mt-1 overflow-auto rounded border p-2">{summary.raw}</pre>
          </details>
        )}
      </div>
    </details>
  );
}

function DetailItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function normalize(params: SearchParams): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(params)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined && first.length > 0) {
      result[key] = first;
    }
  }

  return result;
}

function knownState(value: string): string {
  return (STATE_VALUES as readonly string[]).includes(value) ? value : "discovered";
}

function knownType(value: string): string {
  return (TYPE_VALUES as readonly string[]).includes(value) ? value : "systemd";
}

function knownJobKind(value: string): string {
  return ["scan", "check", "apply", "apt_check", "apt_apply"].includes(value) ? value : "check";
}

function knownJobStatus(value: string): string {
  return ["queued", "running", "succeeded", "failed", "interrupted", "cancelled"].includes(value)
    ? value
    : "unknown";
}

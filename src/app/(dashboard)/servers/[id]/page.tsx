import Link from "next/link";
import { notFound } from "next/navigation";
import { KeyRound, TriangleAlert } from "lucide-react";
import { ServerJobTable } from "@/components/jobs/ServerJobTable";
import { AptActions } from "@/components/packages/AptActions";
import { PackageTable } from "@/components/packages/PackageTable";
import { ServerHeader } from "@/components/servers/ServerHeader";
import { ServerSettingsPanel } from "@/components/servers/ServerSettingsPanel";
import { FoundTable } from "@/components/services/FoundTable";
import { ServiceTable } from "@/components/services/ServiceTable";
import { UpdateAllButton } from "@/components/services/UpdateAllButton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { loadEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db";
import { getSettings } from "@/lib/db/repositories/settings";
import { SERVICE_TYPES } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { t, type Locale } from "@/lib/i18n/config";
import { getLocale } from "@/lib/i18n/server";
import type { KeyFileDto } from "@/lib/servers/types";
import { listKeyFiles } from "@/lib/ssh/keys";
import {
  SERVER_DETAIL_TABS,
  getServerDetail,
  parseServerDetailQuery,
  serverDetailHref,
  type ScanCoverageView,
  type ServerDetail,
  type ServerDetailQuery,
} from "@/lib/views/server-detail";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

const TAB_LABEL_KEYS: Record<(typeof SERVER_DETAIL_TABS)[number], string> = {
  services: "serverDetail.tabs.services",
  packages: "serverDetail.tabs.packages",
  found: "serverDetail.tabs.found",
  history: "serverDetail.tabs.history",
  settings: "serverDetail.tabs.settings",
};

export default async function ServerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const query = parseServerDetailQuery(normalize(await searchParams));
  const db = getDb();
  const detail = await loadServerDetail(db, id, query);
  const locale = await getLocale(db);
  const timezone = getSettings(db).timezone;

  let keys: KeyFileDto[] = [];
  try {
    keys = listKeyFiles(loadEnv().keysDir);
  } catch {
    // ServerSettingsPanel renders the localized missing-keys state.
  }

  const settingsHref = serverDetailHref(id, query, { tab: "settings", page: 1 });

  return (
    <section className="space-y-6">
      <nav aria-label={t(locale, "serverDetail.breadcrumb")} className="text-sm">
        <ol className="text-muted-foreground flex flex-wrap items-center gap-2">
          <li>
            <Link className="underline-offset-4 hover:underline" href="/servers">
              {t(locale, "nav.servers")}
            </Link>
          </li>
          <li aria-hidden="true">→</li>
          <li aria-current="page" className="text-foreground font-medium">
            {detail.server.name}
          </li>
        </ol>
      </nav>

      <ServerHeader
        activeJobs={detail.activeJobs}
        hostKey={detail.hostKey}
        server={detail.server}
        settingsHref={settingsHref}
        timezone={timezone}
      />

      <nav aria-label={t(locale, "serverDetail.tabs.label")}>
        <ul className="bg-muted inline-flex max-w-full flex-wrap gap-1 rounded-lg p-1">
          {SERVER_DETAIL_TABS.map((tab) => {
            const active = query.tab === tab;

            return (
              <li key={tab}>
                <Link
                  aria-current={active ? "page" : undefined}
                  className={
                    active
                      ? "bg-background text-foreground inline-flex rounded-md px-3 py-1 text-sm font-medium shadow-sm"
                      : "text-muted-foreground hover:text-foreground inline-flex rounded-md px-3 py-1 text-sm"
                  }
                  href={serverDetailHref(id, query, { tab, page: 1 })}
                >
                  {t(locale, TAB_LABEL_KEYS[tab])}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {query.tab === "services" && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t(locale, "serverDetail.services.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t(locale, "serverDetail.services.description")}
          </p>
          <UpdateAllButton serverId={id} />
          <ServiceTable
            key={`${id}:${query.tab}:${query.state}:${query.type}:${query.sort}:${query.order}:${query.page}:${query.pageSize}`}
            page={query.page}
            pageSize={query.pageSize}
            query={query}
            registryTotal={detail.servicesRegistryTotal}
            rows={detail.services}
            serverId={id}
            serverName={detail.server.name}
            timezone={timezone}
            total={detail.servicesTotal}
          />
        </section>
      )}

      {query.tab === "packages" && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t(locale, "serverDetail.packages.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t(locale, "serverDetail.packages.description")}
          </p>
          <AptActions serverId={id} />
          <PackageTable
            lastAptCheckAt={detail.lastAptCheckAt}
            packages={detail.packages}
            packagesCheckedAt={detail.packagesCheckedAt}
            query={query}
            rebootRequired={detail.rebootRequired}
            serverId={id}
            timezone={timezone}
          />
        </section>
      )}

      {query.tab === "found" && (
        <FoundSection
          detail={detail}
          locale={locale}
          page={detail.query.page}
          timezone={timezone}
        />
      )}

      {query.tab === "history" && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t(locale, "serverDetail.history.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t(locale, "serverDetail.history.description")}
          </p>
          <ServerJobTable
            jobs={detail.jobs}
            page={detail.query.page}
            pageSize={detail.query.pageSize}
            query={detail.query}
            registryTotal={detail.jobsRegistryTotal}
            serverId={id}
            timezone={timezone}
            total={detail.jobsTotal}
          />
          <Pagination
            baseHref={serverDetailHref(id, detail.query, {
              tab: "history",
              page: Math.max(1, detail.query.page - 1),
            })}
            label={t(locale, "serverDetail.history.pageOf", {
              page: detail.query.page,
              pages: Math.max(1, Math.ceil(detail.jobsTotal / detail.query.pageSize)),
            })}
            nextHref={serverDetailHref(id, detail.query, {
              tab: "history",
              page: detail.query.page + 1,
            })}
            nextLabel={t(locale, "serverDetail.pagination.next")}
            page={detail.query.page}
            pages={Math.max(1, Math.ceil(detail.jobsTotal / detail.query.pageSize))}
            previousLabel={t(locale, "serverDetail.pagination.previous")}
          />
        </section>
      )}

      {query.tab === "settings" && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold tracking-tight">
            {t(locale, "serverDetail.settings.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t(locale, "serverDetail.settings.description")}
          </p>
          <ServerSettingsPanel hostKey={detail.hostKey} keys={keys} server={detail.server} />
        </section>
      )}
    </section>
  );
}

function FoundSection({
  detail,
  locale,
  page,
  timezone,
}: {
  detail: ServerDetail;
  locale: Locale;
  page: number;
  timezone: string;
}) {
  const pages = Math.max(1, Math.ceil(detail.foundTotal / detail.query.pageSize));
  const visiblePage = detail.query.tab === "found" ? page : 1;

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight">
          {t(locale, "serverDetail.found.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t(locale, "serverDetail.found.description")}
        </p>
      </div>

      <CoverageSummary coverage={detail.scan} locale={locale} timezone={timezone} />

      {detail.scan.warnings.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t(locale, "serverDetail.found.warnings")}</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {detail.scan.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      <FoundTable
        emptyRegistryKey={emptyFoundKey(detail)}
        page={visiblePage}
        pageSize={detail.query.pageSize}
        query={detail.query}
        registryTotal={detail.foundRegistryTotal}
        rows={detail.found}
        serverId={detail.server.id}
        total={detail.foundTotal}
      />

      <Pagination
        baseHref={serverDetailHref(detail.server.id, detail.query, {
          tab: "found",
          page: Math.max(1, visiblePage - 1),
        })}
        label={t(locale, "serverDetail.found.pageOf", { page: visiblePage, pages })}
        nextHref={serverDetailHref(detail.server.id, detail.query, {
          tab: "found",
          page: visiblePage + 1,
        })}
        nextLabel={t(locale, "serverDetail.pagination.next")}
        page={visiblePage}
        pages={pages}
        previousLabel={t(locale, "serverDetail.pagination.previous")}
      />
    </section>
  );
}

function CoverageSummary({
  coverage,
  locale,
  timezone,
}: {
  coverage: ScanCoverageView;
  locale: Locale;
  timezone: string;
}) {
  const coveredTypes = SERVICE_TYPES.filter((type) => coverage.types[type] !== undefined);

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t(locale, "serverDetail.found.coverage.title")}</h3>
        <span className="text-muted-foreground text-xs">
          {coverage.jobId === null ? (
            t(locale, "serverDetail.found.coverage.noScan")
          ) : (
            <>
              <Link className="underline underline-offset-4" href={`/jobs/${coverage.jobId}`}>
                {coverage.jobId}
              </Link>{" "}
              · {formatDateTime(coverage.finishedAt, locale, timezone)}
            </>
          )}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <Badge variant={coverage.status === "complete" ? "outline" : "secondary"}>
          {t(locale, `serverDetail.found.coverage.status.${coverage.status}`)}
        </Badge>
        {coveredTypes.map((type) => (
          <Badge key={type} variant="outline">
            {t(locale, `serverDetail.services.type.${type}`)}:{" "}
            {t(
              locale,
              `serverDetail.found.coverage.entry.${coverage.types[type]?.status ?? "unknown"}`,
            )}
          </Badge>
        ))}
        {Object.entries(coverage.counts).map(([key, value]) => (
          <Badge key={key} variant="outline">
            {t(locale, scanCountKey(key))}: {value}
          </Badge>
        ))}
      </div>

      {coverage.status === "partial" && (
        <Alert>
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t(locale, "serverDetail.found.coverage.partialTitle")}</AlertTitle>
          <AlertDescription>{t(locale, "serverDetail.found.coverage.partial")}</AlertDescription>
        </Alert>
      )}

      {coverage.status === "failed" && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t(locale, "serverDetail.found.coverage.failedTitle")}</AlertTitle>
          <AlertDescription>{t(locale, "serverDetail.found.coverage.failed")}</AlertDescription>
        </Alert>
      )}

      {coverage.status === "unknown" && (
        <Alert>
          <KeyRound aria-hidden="true" />
          <AlertDescription>{t(locale, "serverDetail.found.coverage.unknown")}</AlertDescription>
        </Alert>
      )}

      {coverage.status === "complete" && (
        <p className="text-muted-foreground text-sm">
          {t(locale, "serverDetail.found.coverage.complete")}
        </p>
      )}
    </section>
  );
}

function Pagination({
  baseHref,
  label,
  nextHref,
  nextLabel,
  page,
  pages,
  previousLabel,
}: {
  baseHref: string;
  label: string;
  nextHref: string;
  nextLabel: string;
  page: number;
  pages: number;
  previousLabel: string;
}) {
  return (
    <nav aria-label={label} className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground text-sm">{label}</span>
      <span className="flex gap-2">
        {page > 1 ? (
          <Button render={<Link href={baseHref} />} size="sm" variant="outline">
            {previousLabel}
          </Button>
        ) : (
          <Button disabled size="sm" variant="outline">
            {previousLabel}
          </Button>
        )}
        {page < pages ? (
          <Button render={<Link href={nextHref} />} size="sm" variant="outline">
            {nextLabel}
          </Button>
        ) : (
          <Button disabled size="sm" variant="outline">
            {nextLabel}
          </Button>
        )}
      </span>
    </nav>
  );
}

async function loadServerDetail(
  db: ReturnType<typeof getDb>,
  id: string,
  query: ServerDetailQuery,
): Promise<ServerDetail> {
  try {
    return await getServerDetail(db, id, query);
  } catch (error) {
    if (error instanceof UpdaterError && error.code === "NOT_FOUND") {
      notFound();
    }

    throw error;
  }
}

function emptyFoundKey(detail: ServerDetail): string {
  if (detail.foundState === "empty") {
    return "serverDetail.found.emptyComplete";
  }
  if (detail.foundState === "partial" || detail.foundState === "failed") {
    return "serverDetail.found.emptyPartial";
  }

  return "serverDetail.found.emptyUnknown";
}

function scanCountKey(key: string): string {
  return ["created", "updated", "missing"].includes(key) ? `serverDetail.found.count.${key}` : key;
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

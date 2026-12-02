"use client";

import Link from "next/link";
import { useState } from "react";
import { CircleHelp, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useTableRefresh } from "@/components/table/useTableRefresh";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PackageUpdateRow } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import {
  PACKAGE_FILTERS,
  freshnessFor,
  serverDetailFormFields,
  serverDetailHref,
  tableRefreshSignature,
  tableStateMessageKey,
  tableStateRetryKey,
  type ServerDetailQuery,
} from "@/lib/views/server-detail-state";

export interface PackageTableProps {
  serverId: string;
  packages: PackageUpdateRow[];
  packagesCheckedAt: number | null;
  lastAptCheckAt: number | null;
  rebootRequired: boolean;
  query: ServerDetailQuery;
  timezone: string;
  initialLoading?: boolean;
}

interface PackagesResponse {
  packages: PackageUpdateRow[];
  packagesCheckedAt: number | null;
  lastAptCheckAt: number | null;
  rebootRequired: boolean;
}

interface PackageData {
  packages: PackageUpdateRow[];
  packagesCheckedAt: number | null;
  lastAptCheckAt: number | null;
  rebootRequired: boolean;
}

/**
 * APT snapshot view. Missing or stale snapshots are visibly unknown/stale and
 * are never presented as "no updates available".
 */
export function PackageTable({
  serverId,
  packages,
  packagesCheckedAt,
  lastAptCheckAt,
  rebootRequired,
  query,
  timezone,
  initialLoading = false,
}: PackageTableProps) {
  const { t, locale } = useI18n();
  const [now] = useState(() => Date.now());
  const fallback: PackageData = {
    packages,
    packagesCheckedAt,
    lastAptCheckAt,
    rebootRequired,
  };
  const signature = tableRefreshSignature(
    [query.packageFilter, packagesCheckedAt, lastAptCheckAt, rebootRequired],
    packages,
  );
  const { data, state, refreshing, refresh } = useTableRefresh({
    signature,
    fallback,
    total: (value) =>
      query.packageFilter === "security"
        ? value.packages.filter((entry) => entry.isSecurity).length
        : value.packages.length,
    registryTotal: (value) => value.packages.length,
    filterActive: query.packageFilter !== "all",
    initialLoading,
    load: async () => {
      const response = await fetch(`/api/servers/${serverId}/packages`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error("Could not refresh packages");
      }
      return (await response.json()) as PackagesResponse;
    },
  });
  const freshness = freshnessFor(data.packagesCheckedAt, now);
  const visiblePackages =
    query.packageFilter === "security"
      ? data.packages.filter((entry) => entry.isSecurity)
      : data.packages;
  const messageKey = tableStateMessageKey("packages", state);

  return (
    <div className="space-y-4">
      <form
        action={`/servers/${serverId}`}
        className="flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-end"
        method="get"
      >
        {serverDetailFormFields(query, "packages", ["packageFilter"]).map((field) => (
          <input key={field.name} name={field.name} type="hidden" value={field.value} />
        ))}
        <div className="space-y-1 sm:w-56">
          <Label htmlFor="package-filter">{t("serverDetail.packages.filter.label")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={query.packageFilter}
            id="package-filter"
            name="packageFilter"
          >
            {PACKAGE_FILTERS.map((value) => (
              <option key={value} value={value}>
                {t(`serverDetail.packages.filter.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="submit">{t("serverDetail.packages.filter.apply")}</Button>
          <Button
            render={
              <Link
                href={serverDetailHref(serverId, query, {
                  tab: "packages",
                  packageFilter: "all",
                  page: 1,
                })}
              />
            }
            type="button"
            variant="outline"
          >
            {t("serverDetail.packages.filter.reset")}
          </Button>
        </div>
        <div className="flex flex-1 items-center justify-end gap-2">
          {refreshing && (
            <span className="text-muted-foreground text-xs" role="status">
              {t("serverDetail.packages.refreshing")}
            </span>
          )}
          <Button disabled={refreshing} onClick={refresh} size="sm" type="button" variant="outline">
            <RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
            {t("serverDetail.packages.refresh")}
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap gap-2">
        <Badge variant={freshness === "fresh" ? "outline" : "secondary"}>
          {freshness === "unknown" ? (
            <CircleHelp aria-hidden="true" />
          ) : (
            <RotateCcw aria-hidden="true" />
          )}
          {t(`serverDetail.packages.freshness.${freshness}`)}
        </Badge>
        <Badge variant={data.rebootRequired ? "destructive" : "outline"}>
          {data.rebootRequired ? (
            <ShieldAlert aria-hidden="true" />
          ) : (
            <ShieldCheck aria-hidden="true" />
          )}
          {data.rebootRequired
            ? t("serverDetail.packages.rebootRequired")
            : t("serverDetail.packages.noRebootRequired")}
        </Badge>
      </div>

      <dl className="text-muted-foreground grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs">{t("serverDetail.packages.lastSnapshot")}</dt>
          <dd>{formatDateTime(data.packagesCheckedAt, locale, timezone)}</dd>
        </div>
        <div>
          <dt className="text-xs">{t("serverDetail.packages.lastAptAttempt")}</dt>
          <dd>{formatDateTime(data.lastAptCheckAt, locale, timezone)}</dd>
        </div>
      </dl>

      {freshness === "unknown" && (
        <Alert>
          <CircleHelp aria-hidden="true" />
          <AlertDescription>{t("serverDetail.packages.unknown")}</AlertDescription>
        </Alert>
      )}

      {freshness === "stale" && (
        <Alert>
          <RotateCcw aria-hidden="true" />
          <AlertDescription>
            {t("serverDetail.packages.stale", {
              time: formatDateTime(data.packagesCheckedAt, locale, timezone),
            })}
          </AlertDescription>
        </Alert>
      )}

      {state === "initial-loading" && (
        <div aria-label={t("serverDetail.packages.loading")} className="space-y-2" role="status">
          <p className="text-muted-foreground text-sm">{t("serverDetail.packages.loading")}</p>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}

      {state !== "ready" &&
        state !== "initial-loading" &&
        state !== "background-refresh" &&
        !(state === "empty-registry" && freshness !== "fresh") && (
          <Alert
            variant={state === "error" || state === "error-with-data" ? "destructive" : "default"}
          >
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {t(
                  state === "empty-registry" && freshness !== "fresh"
                    ? "serverDetail.packages.unknown"
                    : (messageKey ?? "serverDetail.packages.error"),
                )}
              </span>
              {(state === "error" || state === "error-with-data") && (
                <Button onClick={refresh} size="sm" type="button" variant="outline">
                  {t(tableStateRetryKey("packages"))}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

      {state !== "initial-loading" && visiblePackages.length > 0 && (
        <Table>
          <TableCaption className="sr-only">{t("serverDetail.packages.tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("serverDetail.packages.columns.package")}</TableHead>
              <TableHead>{t("serverDetail.packages.columns.current")}</TableHead>
              <TableHead>{t("serverDetail.packages.columns.new")}</TableHead>
              <TableHead>{t("serverDetail.packages.columns.security")}</TableHead>
              <TableHead>{t("serverDetail.packages.columns.checked")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visiblePackages.map((entry) => (
              <TableRow key={entry.package}>
                <TableCell className="font-medium">{entry.package}</TableCell>
                <TableCell className="font-mono text-xs">{entry.currentVersion}</TableCell>
                <TableCell className="font-mono text-xs">{entry.newVersion}</TableCell>
                <TableCell>
                  {entry.isSecurity ? (
                    <Badge variant="destructive">{t("serverDetail.packages.security")}</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-xs">
                  {formatDateTime(entry.checkedAt, locale, timezone)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

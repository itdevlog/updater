"use client";

import Link from "next/link";
import { RefreshCw } from "lucide-react";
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
import { useI18n } from "@/lib/i18n/client";
import {
  SERVICE_TYPE_FILTERS,
  serverDetailFormFields,
  serverDetailHref,
  tableRefreshSignature,
  tableStateMessageKey,
  tableStateRetryKey,
  type ServerDetailQuery,
} from "@/lib/views/server-detail-state";
import type { ServiceListRow } from "@/lib/views/server-detail";

export interface FoundTableProps {
  serverId: string;
  rows: ServiceListRow[];
  total: number;
  registryTotal: number;
  page: number;
  pageSize: number;
  query: ServerDetailQuery;
  emptyRegistryKey: string;
  initialLoading?: boolean;
}

interface FoundResponse {
  services: ServiceListRow[];
  servicesTotal: number;
}

interface FoundData {
  rows: ServiceListRow[];
  total: number;
  registryTotal: number;
}

/**
 * Discovered table with background refresh, filter-empty state and retry while
 * keeping the scan coverage warning in the parent server-rendered section.
 */
export function FoundTable({
  serverId,
  rows,
  total,
  registryTotal,
  page,
  pageSize,
  query,
  emptyRegistryKey,
  initialLoading = false,
}: FoundTableProps) {
  const { t } = useI18n();
  const fallback: FoundData = { rows, total, registryTotal };
  const signature = tableRefreshSignature([page, query.type, total, registryTotal], rows);
  const { data, state, refreshing, refresh } = useTableRefresh({
    signature,
    fallback,
    total: (value) => value.total,
    registryTotal: (value) => value.registryTotal,
    filterActive: query.type !== "all",
    initialLoading,
    load: async () => {
      const params = new URLSearchParams({
        state: "discovered",
        type: query.type,
        sort: "name",
        order: "asc",
        page: String(page),
        pageSize: String(pageSize),
      });
      const response = await fetch(`/api/servers/${serverId}/services?${params.toString()}`, {
        cache: "no-store",
      });

      if (!response.ok) {
        throw new Error("Could not refresh discovered services");
      }

      const body = (await response.json()) as FoundResponse;
      return { rows: body.services, total: body.servicesTotal, registryTotal };
    },
  });
  const messageKey = tableStateMessageKey("found", state);

  return (
    <div className="space-y-4">
      <form
        action={`/servers/${serverId}`}
        className="flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-end"
        method="get"
      >
        {serverDetailFormFields(query, "found", ["type"]).map((field) => (
          <input key={field.name} name={field.name} type="hidden" value={field.value} />
        ))}
        <div className="space-y-1 sm:w-56">
          <Label htmlFor="found-filter-type">{t("serverDetail.found.filter.type")}</Label>
          <select
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
            defaultValue={query.type}
            id="found-filter-type"
            name="type"
          >
            {SERVICE_TYPE_FILTERS.map((value) => (
              <option key={value} value={value}>
                {value === "all"
                  ? t("serverDetail.found.filter.allTypes")
                  : t(`serverDetail.services.type.${value}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="submit">{t("serverDetail.found.filter.apply")}</Button>
          <Button
            render={
              <Link
                href={serverDetailHref(serverId, query, {
                  tab: "found",
                  type: "all",
                  page: 1,
                })}
              />
            }
            type="button"
            variant="outline"
          >
            {t("serverDetail.found.filter.reset")}
          </Button>
        </div>
        <div className="flex flex-1 items-center justify-end gap-2">
          {refreshing && (
            <span className="text-muted-foreground text-xs" role="status">
              {t("serverDetail.found.refreshing")}
            </span>
          )}
          <Button disabled={refreshing} onClick={refresh} size="sm" type="button" variant="outline">
            <RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
            {t("serverDetail.found.refresh")}
          </Button>
        </div>
      </form>

      {state === "initial-loading" && (
        <div aria-label={t("serverDetail.found.loading")} className="space-y-2" role="status">
          <p className="text-muted-foreground text-sm">{t("serverDetail.found.loading")}</p>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}

      {state !== "ready" && state !== "initial-loading" && state !== "background-refresh" && (
        <Alert
          variant={state === "error" || state === "error-with-data" ? "destructive" : "default"}
        >
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t(
                state === "empty-registry"
                  ? emptyRegistryKey
                  : (messageKey ?? "serverDetail.found.error"),
              )}
            </span>
            {(state === "error" || state === "error-with-data") && (
              <Button onClick={refresh} size="sm" type="button" variant="outline">
                {t(tableStateRetryKey("found"))}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {data.rows.length > 0 && (
        <Table>
          <TableCaption className="sr-only">{t("serverDetail.found.tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("serverDetail.found.columns.name")}</TableHead>
              <TableHead>{t("serverDetail.found.columns.type")}</TableHead>
              <TableHead>{t("serverDetail.found.columns.path")}</TableHead>
              <TableHead>{t("serverDetail.found.columns.state")}</TableHead>
              <TableHead className="text-right">
                {t("serverDetail.found.columns.actions")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((service) => (
              <TableRow key={service.id}>
                <TableCell className="font-medium">{service.name}</TableCell>
                <TableCell>{t(`serverDetail.services.type.${service.type}`)}</TableCell>
                <TableCell className="max-w-80 truncate font-mono text-xs">
                  {service.path ?? service.identifier}
                </TableCell>
                <TableCell>
                  <Badge variant="outline">
                    {t(`serverDetail.services.state.${service.state}`)}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex justify-end">
                    <Button
                      render={<Link href={`/services/${service.id}`} />}
                      size="sm"
                      variant="ghost"
                    >
                      {t("serverDetail.found.open")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckCircle2, CircleAlert, CircleArrowUp, CircleHelp, RefreshCw } from "lucide-react";
import {
  ApplyConfirmDialog,
  type ApplyConfirmItem,
  type ApplyQueuedResult,
} from "@/components/services/ApplyConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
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
import { useTableRefresh } from "@/components/table/useTableRefresh";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import {
  SERVICE_STATE_FILTERS,
  SERVICE_TYPE_FILTERS,
  SERVER_SERVICE_SORTS,
  serverDetailHref,
  serviceStatusView,
  tableRefreshSignature,
  tableStateMessageKey,
  tableStateRetryKey,
  type ServerDetailQuery,
  type ServiceStatusView,
} from "@/lib/views/server-detail-state";
import {
  GLOBAL_SERVICE_SORTS,
  SERVICES_UPDATE_FILTERS,
  servicesPageHref,
  type ServiceTableQuery,
  type ServicesPageQuery,
} from "@/lib/views/services-state";
import { bulkSelectionSummary } from "@/lib/views/service-detail-state";
import {
  BULK_OUTCOMES,
  BULK_SELECTION_LIMIT,
  currentPageSelection,
  prepareBulkApply,
  selectServicesOnPage,
  selectionContextKey,
  summarizeBulkOutcomes,
  toggleServiceSelection,
  type BulkPreviewPayload,
  type BulkOutcomeSummary,
  type BulkResponseItem,
  type BulkServiceDetail,
} from "@/lib/views/service-selection";
import type { ServiceListRow } from "@/lib/views/server-detail";

export interface GlobalServiceTableConfig {
  query: ServicesPageQuery;
  serverOptions: Array<{ id: string; name: string }>;
  tags: string[];
  /** Canonical `/services` reset link; all other links are derived in-client. */
  resetHref: string;
}

export interface ServiceTableProps {
  serverId?: string;
  serverName?: string;
  rows: ServiceListRow[];
  total: number;
  registryTotal: number;
  page: number;
  pageSize: number;
  query: ServiceTableQuery;
  timezone: string;
  /** Optional initial loading state used by future client-owned views. */
  initialLoading?: boolean;
  /**
   * Present on the global `/services` route. That route is server-rendered and
   * deliberately has no separate client list API, so refresh and bulk selection
   * are disabled while the same table markup is reused.
   */
  global?: GlobalServiceTableConfig;
  selectable?: boolean;
  filterActive?: boolean;
}

interface ServicesResponse {
  services: ServiceListRow[];
  servicesTotal: number;
  servicesRegistryTotal: number;
}

/**
 * Reusable server-rendered services table. Refresh is optional: Task 20 can use
 * the same component without the client API, while the server detail page keeps
 * old rows visible during a background refresh and on refresh errors.
 */
export function ServiceTable({
  serverId,
  serverName,
  rows,
  total,
  registryTotal,
  page,
  pageSize,
  query: queryProp,
  timezone,
  initialLoading = false,
  global,
  selectable: selectableProp = true,
  filterActive,
}: ServiceTableProps) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const isGlobal = global !== undefined;
  const selectable = isGlobal ? false : selectableProp;
  const tableQuery: ServiceTableQuery = global?.query ?? queryProp;
  const serverQuery = queryProp as ServerDetailQuery;
  const refreshServerId = serverId ?? "";
  const [now] = useState(() => Date.now());
  const selectionKey = selectionContextKey({
    page,
    state: tableQuery.state,
    type: tableQuery.type,
    sort: tableQuery.sort,
    order: tableQuery.order,
  });
  const [selectionKeyState, setSelectionKeyState] = useState(selectionKey);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionBlocked, setSelectionBlocked] = useState(false);
  const [bulkBusy, setBulkBusy] = useState<"check" | "apply" | null>(null);
  const [bulkErrorKey, setBulkErrorKey] = useState<string | null>(null);
  const [bulkResult, setBulkResult] = useState<{
    action: "check" | "apply";
    summary: BulkOutcomeSummary;
  } | null>(null);
  const [applyItems, setApplyItems] = useState<ApplyConfirmItem[]>([]);
  const [applyOpen, setApplyOpen] = useState(false);
  const signature = tableRefreshSignature(
    [
      page,
      tableQuery.state,
      tableQuery.type,
      tableQuery.sort,
      tableQuery.order,
      total,
      registryTotal,
    ],
    rows,
  );
  const { data, state, refreshing, refresh } = useTableRefresh({
    signature,
    fallback: { rows, total, registryTotal },
    total: (value) => value.total,
    registryTotal: (value) => value.registryTotal,
    filterActive: filterActive ?? (tableQuery.state !== "all" || tableQuery.type !== "all"),
    initialLoading,
    load: async () => {
      const params = new URLSearchParams({
        state: tableQuery.state,
        type: tableQuery.type,
        sort: tableQuery.sort,
        order: tableQuery.order,
        page: String(page),
        pageSize: String(pageSize),
      });
      const response = await fetch(
        `/api/servers/${refreshServerId}/services?${params.toString()}`,
        {
          cache: "no-store",
        },
      );

      if (!response.ok) {
        throw new Error("Could not refresh services");
      }

      const body = (await response.json()) as ServicesResponse;
      return {
        rows: body.services,
        total: body.servicesTotal,
        registryTotal: body.servicesRegistryTotal,
      };
    },
  });
  const pageIds = data.rows.map((service) => service.id);
  // A different page/filter/sort is a different selection context. Deriving an
  // empty list instead of an effect guarantees the displayed count matches what
  // is submitted without a cascading render.
  const effectiveSelectedIds = selectionKeyState === selectionKey ? selectedIds : [];
  const pageSelectedIds = currentPageSelection(effectiveSelectedIds, pageIds);
  const selectedRows = data.rows.filter((service) => pageSelectedIds.includes(service.id));
  const selection = bulkSelectionSummary(pageSelectedIds, pageIds, data.registryTotal);
  const allPageSelected =
    pageIds.length > 0 && pageIds.every((id) => effectiveSelectedIds.includes(id));
  const displayServerName = serverName ?? serverId ?? "";

  function toggleRow(id: string) {
    const next = toggleServiceSelection(effectiveSelectedIds, id);
    setSelectionKeyState(selectionKey);
    setSelectedIds(next.ids);
    setSelectionBlocked(next.blockedByLimit);
    setBulkResult(null);
  }

  function togglePage() {
    if (allPageSelected) {
      setSelectionKeyState(selectionKey);
      setSelectedIds(effectiveSelectedIds.filter((id) => !pageIds.includes(id)));
      setSelectionBlocked(false);
      setBulkResult(null);
      return;
    }

    const next = selectServicesOnPage(effectiveSelectedIds, pageIds);
    setSelectionKeyState(selectionKey);
    setSelectedIds(next.ids);
    setSelectionBlocked(next.blockedByLimit);
    setBulkResult(null);
  }

  function clearSelection() {
    setSelectionKeyState(selectionKey);
    setSelectedIds([]);
    setSelectionBlocked(false);
    setBulkResult(null);
    setBulkErrorKey(null);
  }

  async function bulkCheck() {
    if (selectedRows.length === 0) {
      return;
    }

    setBulkBusy("check");
    setBulkErrorKey(null);
    setBulkResult(null);
    const ids = selectedRows.map((service) => service.id);

    try {
      const response = await fetch("/api/services/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check", ids }),
      });
      if (!response.ok) {
        setBulkErrorKey(await errorKeyFor(response, "serviceDetail.bulk.error"));
        return;
      }

      const body = (await response.json()) as {
        batchId: string | null;
        items: BulkResponseItem[];
      };
      setBulkResult({
        action: "check",
        summary: summarizeBulkOutcomes(ids, body, namesOf(selectedRows)),
      });
      router.refresh();
    } catch {
      setBulkErrorKey("serviceDetail.bulk.error");
    } finally {
      setBulkBusy(null);
    }
  }

  async function prepareApply() {
    if (selectedRows.length === 0) {
      return;
    }

    setBulkBusy("apply");
    setBulkErrorKey(null);
    setBulkResult(null);

    try {
      const prepared = await prepareBulkApply(
        selectedRows,
        displayServerName,
        async (id) => {
          const response = await fetch(`/api/services/${encodeURIComponent(id)}`, {
            cache: "no-store",
          });
          if (!response.ok) {
            return null;
          }
          const body = (await response.json()) as {
            lastSuccessfulCheckAt?: number | null;
            risks?: BulkServiceDetail["risks"];
            eligibility?: BulkServiceDetail["eligibility"];
          };
          if (body.eligibility === undefined) {
            return null;
          }
          return {
            lastSuccessfulCheckAt: body.lastSuccessfulCheckAt ?? null,
            risks: body.risks ?? [],
            eligibility: body.eligibility,
          };
        },
        async (id) => {
          const response = await fetch(`/api/services/${encodeURIComponent(id)}/preview`, {
            cache: "no-store",
          });
          if (!response.ok) {
            return null;
          }
          return (await response.json()) as BulkPreviewPayload;
        },
      );
      setApplyItems(prepared.items);
      setApplyOpen(true);
    } catch {
      setBulkErrorKey("serviceDetail.apply.error");
    } finally {
      setBulkBusy(null);
    }
  }

  function bulkQueued(result: ApplyQueuedResult) {
    setBulkResult({
      action: "apply",
      summary: summarizeBulkOutcomes(
        selectedRows.map((service) => service.id),
        result,
        namesOf(selectedRows),
      ),
    });
    router.refresh();
  }

  const pages = Math.max(1, Math.ceil(data.total / pageSize));
  const pageOutOfRange = isGlobal && data.rows.length === 0 && data.total > 0;
  const showPagination = !isGlobal || (data.total > 0 && !pageOutOfRange);

  return (
    <div className="space-y-4">
      {isGlobal ? (
        <GlobalServiceFilters global={global} />
      ) : (
        <form
          action={`/servers/${serverId}`}
          className="flex flex-col gap-3 rounded-xl border p-3 lg:flex-row lg:items-end"
          method="get"
        >
          <input name="tab" type="hidden" value="services" />
          <div className="flex-1 space-y-1">
            <Label htmlFor="service-filter-state">{t("serverDetail.services.filter.state")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              defaultValue={serverQuery.state}
              id="service-filter-state"
              name="state"
            >
              {SERVICE_STATE_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {value === "all"
                    ? t("serverDetail.services.filter.allStates")
                    : t(`serverDetail.services.state.${value}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1 lg:w-40">
            <Label htmlFor="service-filter-type">{t("serverDetail.services.filter.type")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              defaultValue={serverQuery.type}
              id="service-filter-type"
              name="type"
            >
              {SERVICE_TYPE_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {value === "all"
                    ? t("serverDetail.services.filter.allTypes")
                    : t(`serverDetail.services.type.${value}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1 lg:w-40">
            <Label htmlFor="service-filter-sort">{t("serverDetail.services.filter.sort")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              defaultValue={serverQuery.sort}
              id="service-filter-sort"
              name="sort"
            >
              {SERVER_SERVICE_SORTS.map((value) => (
                <option key={value} value={value}>
                  {t(`serverDetail.services.sort.${value}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1 lg:w-36">
            <Label htmlFor="service-filter-order">{t("serverDetail.services.filter.order")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              defaultValue={serverQuery.order}
              id="service-filter-order"
              name="order"
            >
              <option value="asc">{t("serverDetail.services.filter.orderAsc")}</option>
              <option value="desc">{t("serverDetail.services.filter.orderDesc")}</option>
            </select>
          </div>
          <div className="space-y-1 lg:w-28">
            <Label htmlFor="service-filter-page-size">{t("jobs.pageSize")}</Label>
            <select
              className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
              defaultValue={String(pageSize)}
              id="service-filter-page-size"
              name="pageSize"
            >
              <option value="50">50</option>
              <option value="100">100</option>
            </select>
          </div>
          <div className="flex gap-2">
            <Button type="submit">{t("serverDetail.services.filter.apply")}</Button>
            <Button
              render={
                <Link
                  href={serverDetailHref(serverId ?? "", serverQuery, {
                    tab: "services",
                    state: "all",
                    type: "all",
                    sort: "name",
                    order: "asc",
                    page: 1,
                    pageSize: 50,
                  })}
                />
              }
              type="button"
              variant="outline"
            >
              {t("serverDetail.services.filter.reset")}
            </Button>
          </div>
        </form>
      )}

      {selectable && (
        <section
          aria-label={t("serviceDetail.selection.region")}
          className="space-y-2 rounded-xl border p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              {t("serviceDetail.selection.selected", {
                count: pageSelectedIds.length,
                limit: BULK_SELECTION_LIMIT,
              })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={pageSelectedIds.length === 0 || bulkBusy !== null}
                onClick={bulkCheck}
                size="sm"
                type="button"
                variant="outline"
              >
                {bulkBusy === "check"
                  ? t("serviceDetail.selection.checking")
                  : t("serviceDetail.selection.checkSelected")}
              </Button>
              <Button
                disabled={pageSelectedIds.length === 0 || bulkBusy !== null}
                onClick={prepareApply}
                size="sm"
                type="button"
              >
                {bulkBusy === "apply"
                  ? t("serviceDetail.selection.preparing")
                  : t("serviceDetail.selection.applySelected")}
              </Button>
              <Button
                disabled={pageSelectedIds.length === 0 || bulkBusy !== null}
                onClick={clearSelection}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("serviceDetail.selection.clear")}
              </Button>
            </div>
          </div>

          <p className="text-muted-foreground text-xs">{t("serviceDetail.selection.hint")}</p>
          {pageSelectedIds.length > 0 && selection.otherPagesExist && (
            <p className="text-muted-foreground text-xs">
              {t("serviceDetail.selection.currentPageOnly")}
            </p>
          )}
          {(selection.atLimit || selectionBlocked) && (
            <p className="text-muted-foreground text-xs" role="status">
              {t("serviceDetail.selection.limitReached", { count: BULK_SELECTION_LIMIT })}
            </p>
          )}

          {bulkErrorKey !== null && (
            <Alert aria-live="polite" variant="destructive">
              <AlertDescription>{t(bulkErrorKey)}</AlertDescription>
            </Alert>
          )}

          {bulkResult !== null && (
            <BulkResultPanel action={bulkResult.action} summary={bulkResult.summary} />
          )}
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-sm">
          {t(isGlobal ? "services.count" : "serverDetail.services.count", {
            count: data.total,
          })}
        </span>
        {!isGlobal && (
          <div className="flex items-center gap-2">
            {refreshing && (
              <span className="text-muted-foreground text-xs" role="status">
                {t("serverDetail.services.refreshing")}
              </span>
            )}
            <Button
              disabled={refreshing}
              onClick={refresh}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCw aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
              {t("serverDetail.services.refresh")}
            </Button>
          </div>
        )}
      </div>

      {(state === "error" || state === "error-with-data") && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t(tableStateMessageKey("services", state) ?? "serverDetail.services.error")}
            </span>
            <Button onClick={refresh} size="sm" type="button" variant="outline">
              {t(tableStateRetryKey("services"))}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {state === "initial-loading" && (
        <div aria-label={t("serverDetail.services.loading")} className="space-y-2" role="status">
          <p className="text-muted-foreground text-sm">{t("serverDetail.services.loading")}</p>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}

      {(state === "empty-registry" || state === "empty-filter") && (
        <div className="space-y-2 rounded-xl border p-8 text-center">
          <p className="text-muted-foreground text-sm">
            {t(
              state === "empty-registry"
                ? isGlobal
                  ? "services.emptyRegistry"
                  : "serverDetail.services.emptyRegistry"
                : isGlobal
                  ? "services.emptyFilter"
                  : "serverDetail.services.emptyFilter",
            )}
          </p>
          {state === "empty-filter" && (
            <Button
              render={
                <Link
                  href={
                    isGlobal
                      ? (global?.resetHref ?? "/services")
                      : serverDetailHref(serverId ?? "", serverQuery, {
                          tab: "services",
                          state: "all",
                          type: "all",
                          page: 1,
                        })
                  }
                />
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {t(isGlobal ? "services.filter.reset" : "serverDetail.services.filter.reset")}
            </Button>
          )}
        </div>
      )}

      {pageOutOfRange && (
        <div className="space-y-2 rounded-xl border p-8 text-center" role="status">
          <p className="text-muted-foreground text-sm">
            {t("services.pageEmpty", { page, pages })}
          </p>
          <Button
            render={
              <Link
                href={servicesPageHref((global?.query ?? queryProp) as ServicesPageQuery, {
                  page: pages,
                })}
              />
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {t("services.pageLast", { pages })}
          </Button>
        </div>
      )}

      {state !== "initial-loading" &&
        state !== "empty-registry" &&
        state !== "empty-filter" &&
        data.rows.length > 0 && (
          <Table>
            <TableCaption className="sr-only">
              {t(isGlobal ? "services.tableCaption" : "serverDetail.services.tableCaption")}
            </TableCaption>
            <TableHeader>
              <TableRow>
                {selectable && (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={t("serviceDetail.selection.selectAll")}
                      checked={allPageSelected}
                      onCheckedChange={togglePage}
                    />
                  </TableHead>
                )}
                {isGlobal ? (
                  <>
                    <TableHead>{t("services.columns.server")}</TableHead>
                    <TableHead>{t("services.columns.service")}</TableHead>
                    <TableHead>{t("services.columns.type")}</TableHead>
                    <TableHead>{t("services.columns.update")}</TableHead>
                    <TableHead>{t("services.columns.status")}</TableHead>
                    <TableHead>{t("services.columns.lastSuccessfulCheck")}</TableHead>
                    <TableHead className="text-right">{t("services.columns.actions")}</TableHead>
                  </>
                ) : (
                  <>
                    <TableHead>{t("serverDetail.services.columns.name")}</TableHead>
                    <TableHead>{t("serverDetail.services.columns.type")}</TableHead>
                    <TableHead>{t("serverDetail.services.columns.state")}</TableHead>
                    <TableHead>{t("serverDetail.services.columns.status")}</TableHead>
                    <TableHead>{t("serverDetail.services.columns.version")}</TableHead>
                    <TableHead>{t("serverDetail.services.columns.lastCheck")}</TableHead>
                    <TableHead className="text-right">
                      {t("serverDetail.services.columns.actions")}
                    </TableHead>
                  </>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((service) => {
                const status = serviceStatusView(service, now);
                const previous =
                  service.state === "missing" && service.previousState !== null
                    ? t("serverDetail.services.previousState", {
                        state: t(
                          `serverDetail.services.state.${knownState(service.previousState)}`,
                        ),
                      })
                    : null;

                if (isGlobal) {
                  return (
                    <TableRow key={service.id}>
                      <TableCell>
                        <Link
                          className="underline-offset-4 hover:underline"
                          href={`/servers/${encodeURIComponent(service.serverId)}`}
                        >
                          {service.serverName ?? service.serverId}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Link
                          className="font-medium underline-offset-4 hover:underline"
                          href={`/services/${service.id}`}
                        >
                          {service.name}
                        </Link>
                        <span className="text-muted-foreground block max-w-64 truncate font-mono text-xs">
                          {service.path ?? service.identifier}
                        </span>
                      </TableCell>
                      <TableCell>
                        {t(`serverDetail.services.type.${knownType(service.type)}`)}
                      </TableCell>
                      <TableCell className="text-xs">
                        {service.availableVersion === null
                          ? (service.currentVersion ?? "—")
                          : `${service.currentVersion ?? "—"} → ${service.availableVersion}`}
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-wrap items-center gap-1">
                          <StatusBadge status={status} />
                          {status.stale && (
                            <Badge variant="secondary">{t("serverDetail.services.stale")}</Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs">
                        {service.lastSuccessfulCheckAt === null ||
                        service.lastSuccessfulCheckAt === undefined
                          ? t("services.neverChecked")
                          : formatDateTime(service.lastSuccessfulCheckAt, locale, timezone)}
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end">
                          <Button
                            render={<Link href={`/services/${service.id}`} />}
                            size="sm"
                            variant="ghost"
                          >
                            {t("services.open")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                }

                return (
                  <TableRow key={service.id}>
                    {selectable && (
                      <TableCell>
                        <Checkbox
                          aria-label={t("serviceDetail.selection.selectRow", {
                            name: service.name,
                          })}
                          checked={pageSelectedIds.includes(service.id)}
                          disabled={
                            !pageSelectedIds.includes(service.id) &&
                            pageSelectedIds.length >= BULK_SELECTION_LIMIT
                          }
                          onCheckedChange={() => toggleRow(service.id)}
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <Link
                        className="font-medium underline-offset-4 hover:underline"
                        href={`/services/${service.id}`}
                      >
                        {service.name}
                      </Link>
                      <span className="text-muted-foreground block max-w-64 truncate font-mono text-xs">
                        {service.path ?? service.identifier}
                      </span>
                    </TableCell>
                    <TableCell>
                      {t(`serverDetail.services.type.${knownType(service.type)}`)}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col gap-1">
                        <Badge variant={service.state === "missing" ? "destructive" : "outline"}>
                          {t(`serverDetail.services.state.${knownState(service.state)}`)}
                        </Badge>
                        {previous !== null && (
                          <span className="text-muted-foreground text-xs">{previous}</span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-1">
                        <StatusBadge status={status} />
                        {status.stale && (
                          <Badge variant="secondary">{t("serverDetail.services.stale")}</Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {service.availableVersion === null
                        ? "—"
                        : `${service.currentVersion ?? "—"} → ${service.availableVersion}`}
                    </TableCell>
                    <TableCell className="text-xs">
                      {service.lastCheckedAt === null
                        ? t("serverDetail.services.neverChecked")
                        : formatDateTime(service.lastCheckedAt, locale, timezone)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end">
                        <Button
                          render={<Link href={`/services/${service.id}`} />}
                          size="sm"
                          variant="ghost"
                        >
                          {t("serverDetail.services.open")}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

      {showPagination && (
        <nav
          aria-label={t(isGlobal ? "services.pageOf" : "serverDetail.services.pageOf", {
            page,
            pages,
          })}
          className="flex items-center justify-between gap-2"
        >
          <span className="text-muted-foreground text-sm">
            {t(isGlobal ? "services.pageOf" : "serverDetail.services.pageOf", { page, pages })}
          </span>
          <span className="flex gap-2">
            {page > 1 ? (
              <Button
                render={
                  <Link
                    href={
                      isGlobal
                        ? servicesPageHref((global?.query ?? queryProp) as ServicesPageQuery, {
                            page: page - 1,
                          })
                        : serverDetailHref(serverId ?? "", serverQuery, {
                            tab: "services",
                            page: page - 1,
                          })
                    }
                  />
                }
                size="sm"
                variant="outline"
              >
                {t(
                  isGlobal
                    ? "services.pagination.previous"
                    : "serverDetail.services.pagination.previous",
                )}
              </Button>
            ) : (
              <Button disabled size="sm" variant="outline">
                {t(
                  isGlobal
                    ? "services.pagination.previous"
                    : "serverDetail.services.pagination.previous",
                )}
              </Button>
            )}
            {page < pages ? (
              <Button
                render={
                  <Link
                    href={
                      isGlobal
                        ? servicesPageHref((global?.query ?? queryProp) as ServicesPageQuery, {
                            page: page + 1,
                          })
                        : serverDetailHref(serverId ?? "", serverQuery, {
                            tab: "services",
                            page: page + 1,
                          })
                    }
                  />
                }
                size="sm"
                variant="outline"
              >
                {t(isGlobal ? "services.pagination.next" : "serverDetail.services.pagination.next")}
              </Button>
            ) : (
              <Button disabled size="sm" variant="outline">
                {t(isGlobal ? "services.pagination.next" : "serverDetail.services.pagination.next")}
              </Button>
            )}
          </span>
        </nav>
      )}

      {selectable && (
        <ApplyConfirmDialog
          items={applyItems}
          onOpenChange={setApplyOpen}
          onQueued={bulkQueued}
          open={applyOpen}
          pageIds={pageIds}
          timezone={timezone}
        />
      )}
    </div>
  );
}

function GlobalServiceFilters({ global }: { global: GlobalServiceTableConfig }) {
  const { t } = useI18n();
  const query = global.query;
  const selectClass =
    "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3";

  return (
    <form
      action="/services"
      className="grid gap-3 rounded-xl border p-3 sm:grid-cols-2 xl:grid-cols-4"
      method="get"
    >
      <div className="space-y-1">
        <Label htmlFor="services-filter-server">{t("services.filter.server")}</Label>
        <select
          className={selectClass}
          defaultValue={query.serverId ?? ""}
          id="services-filter-server"
          name="serverId"
        >
          <option value="">{t("services.filter.allServers")}</option>
          {global.serverOptions.map((server) => (
            <option key={server.id} value={server.id}>
              {server.name}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-tag">{t("services.filter.tag")}</Label>
        <select
          className={selectClass}
          defaultValue={query.tag ?? ""}
          id="services-filter-tag"
          name="tag"
        >
          <option value="">{t("services.filter.allTags")}</option>
          {global.tags.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-search">{t("services.filter.search")}</Label>
        <Input
          defaultValue={query.search ?? ""}
          id="services-filter-search"
          name="search"
          placeholder={t("services.filter.searchPlaceholder")}
          type="search"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-update">{t("services.filter.updateStatus")}</Label>
        <select
          className={selectClass}
          defaultValue={query.updateStatus}
          id="services-filter-update"
          name="updateStatus"
        >
          {SERVICES_UPDATE_FILTERS.map((value) => (
            <option key={value} value={value}>
              {t(
                value === "all"
                  ? "services.filter.allUpdates"
                  : value === "update_available"
                    ? "services.filter.updateAvailable"
                    : value === "ok"
                      ? "services.filter.upToDate"
                      : value === "unknown"
                        ? "services.filter.unknown"
                        : "services.filter.error",
              )}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-state">{t("services.filter.state")}</Label>
        <select
          className={selectClass}
          defaultValue={query.state}
          id="services-filter-state"
          name="state"
        >
          {SERVICE_STATE_FILTERS.map((value) => (
            <option key={value} value={value}>
              {value === "all"
                ? t("services.filter.allStates")
                : t(`serverDetail.services.state.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-type">{t("services.filter.type")}</Label>
        <select
          className={selectClass}
          defaultValue={query.type}
          id="services-filter-type"
          name="type"
        >
          {SERVICE_TYPE_FILTERS.map((value) => (
            <option key={value} value={value}>
              {value === "all"
                ? t("services.filter.allTypes")
                : t(`serverDetail.services.type.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-sort">{t("services.filter.sort")}</Label>
        <select
          className={selectClass}
          defaultValue={query.sort}
          id="services-filter-sort"
          name="sort"
        >
          {GLOBAL_SERVICE_SORTS.map((value) => (
            <option key={value} value={value}>
              {t(`services.sort.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-order">{t("services.filter.order")}</Label>
        <select
          className={selectClass}
          defaultValue={query.order}
          id="services-filter-order"
          name="order"
        >
          <option value="asc">{t("services.filter.orderAsc")}</option>
          <option value="desc">{t("services.filter.orderDesc")}</option>
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="services-filter-page-size">{t("jobs.pageSize")}</Label>
        <select
          className={selectClass}
          defaultValue={String(query.pageSize)}
          id="services-filter-page-size"
          name="pageSize"
        >
          <option value="50">50</option>
          <option value="100">100</option>
        </select>
      </div>
      <div className="flex items-end gap-2 sm:col-span-2 xl:col-span-1">
        <Button type="submit">{t("services.filter.apply")}</Button>
        <Button render={<Link href={global.resetHref} />} type="button" variant="outline">
          {t("services.filter.reset")}
        </Button>
      </div>
    </form>
  );
}

function BulkResultPanel({
  action,
  summary,
}: {
  action: "check" | "apply";
  summary: BulkOutcomeSummary;
}) {
  const { t } = useI18n();

  return (
    <section
      aria-live="polite"
      className="space-y-2 rounded-lg border p-3"
      data-testid="bulk-result"
    >
      <h3 className="text-sm font-medium">
        {t(action === "check" ? "serviceDetail.bulk.titleCheck" : "serviceDetail.bulk.titleApply")}
      </h3>
      <p className="text-sm">{t("serviceDetail.bulk.requested", { count: summary.requested })}</p>
      {!summary.totalMatches && (
        <p className="text-destructive text-xs">{t("serviceDetail.bulk.totalMismatch")}</p>
      )}
      <p className="flex flex-wrap gap-1 text-xs">
        {BULK_OUTCOMES.map((outcome) => (
          <Badge key={outcome} variant={outcome === "failed" ? "destructive" : "outline"}>
            {t(`serviceDetail.bulk.outcome.${outcome}`)}: {summary.counts[outcome]}
          </Badge>
        ))}
      </p>
      <p className="text-sm">
        {summary.createdCount > 0
          ? t("serviceDetail.bulk.queued", { count: summary.createdCount })
          : t("serviceDetail.bulk.noneQueued")}
      </p>
      {summary.batchId !== null && (
        <Link
          className="text-sm underline underline-offset-4"
          href={`/jobs?batchId=${encodeURIComponent(summary.batchId)}`}
        >
          {t("serviceDetail.apply.openBatch")}
        </Link>
      )}
      <ul className="space-y-1 text-xs">
        {summary.items.map((item) => (
          <li className="flex flex-wrap items-center gap-2" key={item.id}>
            <span className="font-medium">{item.name}</span>
            <span>{t(`serviceDetail.bulk.outcome.${item.outcome}`)}</span>
            {item.code !== undefined && <span>· {t(`errors.${item.code}`)}</span>}
            {item.jobId !== undefined && (
              <Link
                className="underline underline-offset-4"
                href={`/jobs/${encodeURIComponent(item.jobId)}`}
              >
                {t("serviceDetail.actions.openJob")}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function namesOf(rows: readonly ServiceListRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

async function errorKeyFor(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code === undefined ? fallback : `errors.${body.error.code}`;
  } catch {
    return fallback;
  }
}

function StatusBadge({ status }: { status: ServiceStatusView }) {
  const { t } = useI18n();

  return (
    <Badge
      variant={
        status.tone === "danger"
          ? "destructive"
          : status.tone === "warning"
            ? "secondary"
            : "outline"
      }
    >
      {statusIcon(status.tone)}
      {t(status.labelKey)}
    </Badge>
  );
}

function statusIcon(tone: ServiceStatusView["tone"]) {
  switch (tone) {
    case "success":
      return <CheckCircle2 aria-hidden="true" />;
    case "warning":
      return <CircleArrowUp aria-hidden="true" />;
    case "danger":
      return <CircleAlert aria-hidden="true" />;
    default:
      return <CircleHelp aria-hidden="true" />;
  }
}

function knownState(value: string): string {
  return ["discovered", "enabled", "disabled", "ignored", "missing"].includes(value)
    ? value
    : "discovered";
}

function knownType(value: string): string {
  return ["compose", "git", "systemd", "container"].includes(value) ? value : "systemd";
}

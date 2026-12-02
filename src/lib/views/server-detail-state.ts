import { z } from "zod";
import type { JobKind, JobStatus } from "@/lib/domain/job";
import {
  SERVICE_STATES,
  SERVICE_TYPES,
  type ServiceState,
  type ServiceStatus,
  type ServiceType,
} from "@/lib/domain/types";
import type { ScanCoverageStatus } from "@/lib/discovery/types";

export const SERVER_DETAIL_TABS = ["services", "packages", "found", "history", "settings"] as const;
export type ServerDetailTab = (typeof SERVER_DETAIL_TABS)[number];

export const SERVER_SERVICE_SORTS = ["name", "state", "status", "checked", "updated"] as const;
export type ServerServiceSort = (typeof SERVER_SERVICE_SORTS)[number];

export const SERVICE_STATE_FILTERS = ["all", ...SERVICE_STATES] as const;
export const SERVICE_TYPE_FILTERS = ["all", ...SERVICE_TYPES] as const;
export const SERVICE_SORT_ORDERS = ["asc", "desc"] as const;
export const PACKAGE_FILTERS = ["all", "security"] as const;
export type PackageFilter = (typeof PACKAGE_FILTERS)[number];
export const JOB_STATUS_FILTERS = [
  "all",
  "queued",
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "cancelled",
] as const satisfies readonly ("all" | JobStatus)[];
export const JOB_KIND_FILTERS = [
  "all",
  "scan",
  "check",
  "apply",
  "apt_check",
  "apt_apply",
] as const satisfies readonly ("all" | JobKind)[];

export const serverDetailQuerySchema = z.object({
  tab: z.enum(SERVER_DETAIL_TABS).default("services"),
  state: z.enum(SERVICE_STATE_FILTERS).default("all"),
  type: z.enum(SERVICE_TYPE_FILTERS).default("all"),
  packageFilter: z.enum(PACKAGE_FILTERS).default("all"),
  jobStatus: z.enum(JOB_STATUS_FILTERS).default("all"),
  jobKind: z.enum(JOB_KIND_FILTERS).default("all"),
  sort: z.enum(SERVER_SERVICE_SORTS).default("name"),
  order: z.enum(SERVICE_SORT_ORDERS).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value) => value === 50 || value === 100, "pageSize must be 50 or 100")
    .default(50),
});

export const serverServicesQuerySchema = serverDetailQuerySchema.omit({
  tab: true,
  packageFilter: true,
  jobStatus: true,
  jobKind: true,
});

export type ServerDetailQuery = z.infer<typeof serverDetailQuerySchema>;
export type ServerServicesQuery = z.infer<typeof serverServicesQuerySchema>;

export const DEFAULT_SERVER_DETAIL_QUERY: ServerDetailQuery = serverDetailQuerySchema.parse({});

/**
 * Invalid or partial URL parameters collapse to the complete safe default set
 * so Back/Forward never renders a half-parsed table.
 */
export function parseServerDetailQuery(input: unknown): ServerDetailQuery {
  const parsed = serverDetailQuerySchema.safeParse(input);

  return parsed.success ? parsed.data : serverDetailQuerySchema.parse({});
}

export function parseServerServicesQuery(input: unknown): ServerServicesQuery {
  const parsed = serverServicesQuerySchema.safeParse(input);

  return parsed.success ? parsed.data : serverServicesQuerySchema.parse({});
}

/**
 * The only source of tab/filter/sort/page links. Defaults are omitted so the
 * canonical services view stays at `/servers/{id}` while every non-default
 * choice survives browser Back/Forward.
 */
export function serverDetailHref(
  serverId: string,
  query: ServerDetailQuery,
  overrides: Partial<ServerDetailQuery> = {},
): string {
  const merged: ServerDetailQuery = { ...query, ...overrides };
  const params = new URLSearchParams();

  if (merged.tab !== "services") params.set("tab", merged.tab);
  if (merged.state !== "all") params.set("state", merged.state);
  if (merged.type !== "all") params.set("type", merged.type);
  if (merged.packageFilter !== "all") params.set("packageFilter", merged.packageFilter);
  if (merged.jobStatus !== "all") params.set("jobStatus", merged.jobStatus);
  if (merged.jobKind !== "all") params.set("jobKind", merged.jobKind);
  if (merged.sort !== "name") params.set("sort", merged.sort);
  if (merged.order !== "asc") params.set("order", merged.order);
  if (merged.page !== 1) params.set("page", String(merged.page));
  if (merged.pageSize !== 50) params.set("pageSize", String(merged.pageSize));

  const search = params.toString();

  return `/servers/${encodeURIComponent(serverId)}${search.length === 0 ? "" : `?${search}`}`;
}

export const SERVER_DETAIL_FORM_FIELDS = [
  "state",
  "type",
  "packageFilter",
  "jobStatus",
  "jobKind",
  "sort",
  "order",
  "pageSize",
] as const;
export type ServerDetailFormFieldName = (typeof SERVER_DETAIL_FORM_FIELDS)[number];

export interface ServerDetailFormField {
  name: "tab" | ServerDetailFormFieldName;
  value: string;
}

/**
 * Hidden GET-form fields for a single filter form. Page is deliberately absent
 * so changing a filter resets pagination, while pageSize and every other
 * non-default URL choice survive the submit.
 */
export function serverDetailFormFields(
  query: ServerDetailQuery,
  tab: ServerDetailTab,
  omit: readonly ServerDetailFormFieldName[] = [],
): ServerDetailFormField[] {
  const fields: ServerDetailFormField[] = [{ name: "tab", value: tab }];

  for (const name of SERVER_DETAIL_FORM_FIELDS) {
    if (omit.includes(name)) continue;

    const value = String(query[name]);
    if (value !== String(DEFAULT_SERVER_DETAIL_QUERY[name])) {
      fields.push({ name, value });
    }
  }

  return fields;
}

export type TableState =
  | "initial-loading"
  | "background-refresh"
  | "ready"
  | "empty-registry"
  | "empty-filter"
  | "error"
  | "error-with-data";

export interface TableStateInput {
  loading?: boolean;
  refreshing?: boolean;
  error?: boolean;
  /** Rows visible under the current filter/page. */
  total: number;
  /** Rows in the registry before filtering. */
  registryTotal: number;
  filterActive?: boolean;
}

/**
 * Distinguishes every table state required by the hardening spec. Old data is
 * never cleared by a refresh error (`error-with-data`), and an empty registry
 * is never confused with an empty filter result.
 */
export function classifyTableState(input: TableStateInput): TableState {
  if (input.error === true && input.total > 0) {
    return "error-with-data";
  }
  if (input.error === true) {
    return "error";
  }
  if (input.loading === true && input.total === 0) {
    return "initial-loading";
  }
  if (input.refreshing === true && input.total > 0) {
    return "background-refresh";
  }
  if (input.total === 0 && input.registryTotal === 0) {
    return "empty-registry";
  }
  if (input.total === 0) {
    return "empty-filter";
  }

  return "ready";
}

export const REFRESHABLE_TABLES = ["services", "packages", "found", "history"] as const;
export type RefreshableTable = (typeof REFRESHABLE_TABLES)[number];

const TABLE_STATE_MESSAGE_KEYS: Record<
  RefreshableTable,
  Record<Exclude<TableState, "ready">, string>
> = {
  services: {
    "initial-loading": "serverDetail.services.loading",
    "background-refresh": "serverDetail.services.refreshing",
    "empty-registry": "serverDetail.services.emptyRegistry",
    "empty-filter": "serverDetail.services.emptyFilter",
    error: "serverDetail.services.error",
    "error-with-data": "serverDetail.services.errorWithData",
  },
  packages: {
    "initial-loading": "serverDetail.packages.loading",
    "background-refresh": "serverDetail.packages.refreshing",
    "empty-registry": "serverDetail.packages.empty",
    "empty-filter": "serverDetail.packages.emptyFilter",
    error: "serverDetail.packages.error",
    "error-with-data": "serverDetail.packages.errorWithData",
  },
  found: {
    "initial-loading": "serverDetail.found.loading",
    "background-refresh": "serverDetail.found.refreshing",
    "empty-registry": "serverDetail.found.emptyUnknown",
    "empty-filter": "serverDetail.found.emptyFilter",
    error: "serverDetail.found.error",
    "error-with-data": "serverDetail.found.errorWithData",
  },
  history: {
    "initial-loading": "serverDetail.history.loading",
    "background-refresh": "serverDetail.history.refreshing",
    "empty-registry": "serverDetail.history.empty",
    "empty-filter": "serverDetail.history.emptyFilter",
    error: "serverDetail.history.error",
    "error-with-data": "serverDetail.history.errorWithData",
  },
};

const TABLE_RETRY_KEYS: Record<RefreshableTable, string> = {
  services: "serverDetail.services.retry",
  packages: "serverDetail.packages.retry",
  found: "serverDetail.found.retry",
  history: "serverDetail.history.retry",
};

export function tableStateMessageKey(table: RefreshableTable, state: TableState): string | null {
  return state === "ready" ? null : TABLE_STATE_MESSAGE_KEYS[table][state];
}

export function tableStateRetryKey(table: RefreshableTable): string {
  return TABLE_RETRY_KEYS[table];
}

/**
 * Content-sensitive signature for a client refresh override. Ids/counts alone
 * are not enough: a row can change status/version without changing identity.
 */
export function tableRefreshSignature(
  parts: readonly (string | number | boolean | null | undefined)[],
  rows: readonly unknown[],
): string {
  return `${parts.map((part) => String(part)).join("|")}::${JSON.stringify(rows)}`;
}

export interface RefreshOverride<T> {
  signature: string;
  data: T;
}

/**
 * A refresh result may only win while the server-rendered props still describe
 * the same content. Any newer server content invalidates the override.
 */
export function resolveRefreshOverride<T>(
  override: RefreshOverride<T> | null,
  signature: string,
  fallback: T,
): T {
  return override !== null && override.signature === signature ? override.data : fallback;
}

export const STALE_AFTER_MS = 24 * 60 * 60_000;

export type DataFreshness = "unknown" | "stale" | "fresh";

export function freshnessFor(
  timestamp: number | null | undefined,
  now: number,
  staleAfterMs = STALE_AFTER_MS,
): DataFreshness {
  if (timestamp === null || timestamp === undefined) {
    return "unknown";
  }

  return now - timestamp > staleAfterMs ? "stale" : "fresh";
}

export interface ServiceStatusView {
  labelKey: string;
  stale: boolean;
  hasUpdate: boolean;
  tone: "success" | "warning" | "neutral" | "danger";
}

export interface ServiceStatusInput {
  status: ServiceStatus | string;
  updateAvailable: boolean;
  lastCheckedAt: number | null;
}

/**
 * Status is always rendered as text and an icon. `unknown` can never become
 * "no updates", and an old successful check is additionally marked stale.
 */
export function serviceStatusView(service: ServiceStatusInput, now: number): ServiceStatusView {
  const stale =
    service.lastCheckedAt === null || freshnessFor(service.lastCheckedAt, now) === "stale";

  if (service.updateAvailable || service.status === "update_available") {
    return {
      labelKey: "serverDetail.services.status.updateAvailable",
      stale,
      hasUpdate: true,
      tone: "warning",
    };
  }

  switch (service.status) {
    case "ok":
      return {
        labelKey: "serverDetail.services.status.noUpdates",
        stale,
        hasUpdate: false,
        tone: "success",
      };
    case "error":
      return {
        labelKey: "serverDetail.services.status.error",
        stale,
        hasUpdate: false,
        tone: "danger",
      };
    default:
      return {
        labelKey: "serverDetail.services.status.unknown",
        stale: true,
        hasUpdate: false,
        tone: "neutral",
      };
  }
}

export interface ScanCoverageEntry {
  status: ScanCoverageStatus;
  roots: string[];
}

export interface ScanCoverageView {
  jobId: string | null;
  finishedAt: number | null;
  status: ScanCoverageStatus | "unknown";
  warnings: string[];
  types: Partial<Record<ServiceType, ScanCoverageEntry>>;
  partialTypes: ServiceType[];
  failedTypes: ServiceType[];
  counts: Record<string, number>;
}

export interface ScanJobMeta {
  id: string;
  createdAt: number;
  finishedAt: number | null;
}

const COVERAGE_STATUSES: readonly ScanCoverageStatus[] = ["complete", "partial", "failed"];

/**
 * Extracts the saved scan result. Missing coverage stays `unknown`; it must not
 * be mistaken for an authoritative empty registry.
 */
export function summarizeScanCoverage(result: unknown, job: ScanJobMeta | null): ScanCoverageView {
  const view: ScanCoverageView = {
    jobId: job?.id ?? null,
    finishedAt: job?.finishedAt ?? null,
    status: "unknown",
    warnings: [],
    types: {},
    partialTypes: [],
    failedTypes: [],
    counts: {},
  };

  if (!isRecord(result)) {
    return view;
  }

  if (Array.isArray(result.warnings)) {
    view.warnings = result.warnings.filter(
      (warning): warning is string => typeof warning === "string",
    );
  }
  if (isRecord(result.counts)) {
    for (const [key, value] of Object.entries(result.counts)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        view.counts[key] = value;
      }
    }
  }

  if (!isRecord(result.coverage)) {
    return view;
  }

  let hasCoverage = false;
  for (const type of SERVICE_TYPES) {
    const raw = result.coverage[type];
    if (!isRecord(raw) || !isCoverageStatus(raw.status)) {
      continue;
    }

    hasCoverage = true;
    view.types[type] = {
      status: raw.status,
      roots: Array.isArray(raw.roots)
        ? raw.roots.filter((root): root is string => typeof root === "string")
        : [],
    };
    if (raw.status === "partial") view.partialTypes.push(type);
    if (raw.status === "failed") view.failedTypes.push(type);
  }

  if (!hasCoverage) {
    return view;
  }
  if (view.failedTypes.length > 0) {
    view.status = "failed";
  } else if (view.partialTypes.length > 0) {
    view.status = "partial";
  } else {
    view.status = "complete";
  }

  return view;
}

export type FoundState = "not-scanned" | "partial" | "failed" | "empty" | "ready";

/**
 * Partial/failed coverage is a warning, never a complete empty registry. Only a
 * complete scan with zero discovered services is an authoritative empty state.
 */
export function classifyFoundState(foundTotal: number, coverage: ScanCoverageView): FoundState {
  if (coverage.status === "failed") {
    return "failed";
  }
  if (coverage.status === "partial") {
    return "partial";
  }
  if (foundTotal > 0) {
    return "ready";
  }

  return coverage.status === "complete" ? "empty" : "not-scanned";
}

export type HostKeyState = "confirmed" | "unconfirmed" | "mismatch";

export interface MismatchJobRef {
  id: string;
  detectedAt: number;
}

export interface HostKeyStateInput {
  fingerprint: string | null;
  mismatchJob: MismatchJobRef | null;
  lastError: string | null;
  /** Persisted evidence of the last successful connection or rotation. */
  lastSeenAt?: number | null;
}

export interface HostKeyView {
  state: HostKeyState;
  jobId: string | null;
  detectedAt: number | null;
  reason: "job" | "lastError" | null;
}

/**
 * Host-key mismatch is derived from server fields plus the latest recorded job
 * error, never stored as a separate column. It stays distinct from ordinary
 * offline status and remains actionable.
 */
export function deriveHostKeyState(input: HostKeyStateInput): HostKeyView {
  const lastSeenAt = input.lastSeenAt ?? null;
  const mismatchJob =
    input.mismatchJob !== null && (lastSeenAt === null || input.mismatchJob.detectedAt > lastSeenAt)
      ? input.mismatchJob
      : null;

  if (mismatchJob !== null) {
    return {
      state: "mismatch",
      jobId: mismatchJob.id,
      detectedAt: mismatchJob.detectedAt,
      reason: "job",
    };
  }
  if (isHostKeyMismatchError(input.lastError)) {
    return { state: "mismatch", jobId: null, detectedAt: null, reason: "lastError" };
  }
  if (input.fingerprint === null || input.fingerprint.trim().length === 0) {
    return { state: "unconfirmed", jobId: null, detectedAt: null, reason: null };
  }

  return { state: "confirmed", jobId: null, detectedAt: null, reason: null };
}

export function isHostKeyMismatchError(message: string | null | undefined): boolean {
  if (message === null || message === undefined || message.length === 0) {
    return false;
  }

  return (
    /HOST_KEY_MISMATCH/i.test(message) ||
    /host\s*key[^.\n]*(?:mismatch|does not match)/i.test(message)
  );
}

export function isServiceStateFilter(value: string): value is ServiceState | "all" {
  return (SERVICE_STATE_FILTERS as readonly string[]).includes(value);
}

function isCoverageStatus(value: unknown): value is ScanCoverageStatus {
  return typeof value === "string" && (COVERAGE_STATUSES as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

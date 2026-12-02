import { z } from "zod";
import {
  SERVICE_STATES,
  SERVICE_TYPES,
  type ServiceState,
  type ServiceType,
} from "@/lib/domain/types";

export const SERVICES_UPDATE_FILTERS = [
  "all",
  "update_available",
  "ok",
  "unknown",
  "error",
] as const;
export type ServicesUpdateFilter = (typeof SERVICES_UPDATE_FILTERS)[number];

export const GLOBAL_SERVICE_SORTS = [
  "server",
  "service",
  "type",
  "status",
  "checked",
  "updated",
] as const;
export type GlobalServiceSort = (typeof GLOBAL_SERVICE_SORTS)[number];

export const SERVICE_SORT_ORDERS = ["asc", "desc"] as const;
export type ServiceSortOrder = (typeof SERVICE_SORT_ORDERS)[number];

const optionalText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim().length === 0 ? undefined : value),
    z.string().trim().min(1).max(max).optional(),
  );

/**
 * The global `/services` filters live entirely in the URL. Unknown keys are
 * ignored so unrelated query parameters never reset a valid Back/Forward view.
 */
export const servicesPageQuerySchema = z.object({
  serverId: optionalText(128),
  tag: optionalText(64),
  type: z.enum(["all", ...SERVICE_TYPES]).default("all"),
  state: z.enum(["all", ...SERVICE_STATES]).default("all"),
  updateStatus: z.enum(SERVICES_UPDATE_FILTERS).default("all"),
  search: optionalText(200),
  sort: z.enum(GLOBAL_SERVICE_SORTS).default("server"),
  order: z.enum(SERVICE_SORT_ORDERS).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value) => value === 50 || value === 100, "pageSize must be 50 or 100")
    .default(50),
});

export type ServicesPageQuery = z.infer<typeof servicesPageQuerySchema>;

export const DEFAULT_SERVICES_PAGE_QUERY: ServicesPageQuery = servicesPageQuerySchema.parse({});

/** Invalid or partial parameters collapse to the complete safe default set. */
export function parseServicesPageQuery(input: unknown): ServicesPageQuery {
  const parsed = servicesPageQuerySchema.safeParse(input);

  return parsed.success ? parsed.data : servicesPageQuerySchema.parse({});
}

/**
 * The only source of global services links. Defaults are omitted so the
 * canonical list is `/services`; every non-default choice survives
 * Back/Forward because it stays in the URL.
 */
export function servicesPageHref(
  query: ServicesPageQuery,
  overrides: Partial<ServicesPageQuery> = {},
): string {
  const merged: ServicesPageQuery = { ...query };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      (merged as Record<string, unknown>)[key] = value;
    }
  }

  const params = new URLSearchParams();

  if (merged.serverId !== undefined) params.set("serverId", merged.serverId);
  if (merged.tag !== undefined) params.set("tag", merged.tag);
  if (merged.type !== "all") params.set("type", merged.type);
  if (merged.state !== "all") params.set("state", merged.state);
  if (merged.updateStatus !== "all") params.set("updateStatus", merged.updateStatus);
  if (merged.search !== undefined) params.set("search", merged.search);
  if (merged.sort !== "server") params.set("sort", merged.sort);
  if (merged.order !== "asc") params.set("order", merged.order);
  if (merged.page !== 1) params.set("page", String(merged.page));
  if (merged.pageSize !== 50) params.set("pageSize", String(merged.pageSize));

  const search = params.toString();

  return `/services${search.length === 0 ? "" : `?${search}`}`;
}

/** Empty registry and empty filter are intentionally distinguished by the view. */
export function isServicesFilterActive(query: ServicesPageQuery): boolean {
  return (
    query.serverId !== undefined ||
    query.tag !== undefined ||
    query.type !== "all" ||
    query.state !== "all" ||
    query.updateStatus !== "all" ||
    query.search !== undefined
  );
}

export interface ServiceTableQuery {
  state: ServiceState | "all";
  type: ServiceType | "all";
  sort: string;
  order: ServiceSortOrder;
}

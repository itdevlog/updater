import type { CommandPreview } from "@/lib/domain/command-plan";
import type { ServiceState, ServiceType } from "@/lib/domain/types";
import type { ApplyRiskView } from "@/lib/views/service-detail-state";
import type { ServiceListRow } from "@/lib/views/server-detail";

export const BULK_SELECTION_LIMIT = 100;

export type SelectableService = ServiceListRow;

export type BulkOutcome = "created" | "skipped" | "unsupported" | "failed";

export const BULK_OUTCOMES: readonly BulkOutcome[] = [
  "created",
  "skipped",
  "unsupported",
  "failed",
];

export interface SelectionChange {
  ids: string[];
  blockedByLimit: boolean;
}

/** Adds/removes one id without ever exceeding the bulk selection limit. */
export function toggleServiceSelection(
  selectedIds: readonly string[],
  id: string,
  limit = BULK_SELECTION_LIMIT,
): SelectionChange {
  const ids = [...selectedIds];
  const index = ids.indexOf(id);

  if (index >= 0) {
    ids.splice(index, 1);
    return { ids, blockedByLimit: false };
  }
  if (ids.length >= limit) {
    return { ids, blockedByLimit: true };
  }

  ids.push(id);
  return { ids, blockedByLimit: false };
}

/** Adds the visible page's ids, preserving earlier selections up to the limit. */
export function selectServicesOnPage(
  selectedIds: readonly string[],
  pageIds: readonly string[],
  limit = BULK_SELECTION_LIMIT,
): SelectionChange {
  const ids = [...selectedIds];
  let blockedByLimit = false;

  for (const id of pageIds) {
    if (ids.includes(id)) {
      continue;
    }
    if (ids.length >= limit) {
      blockedByLimit = true;
      break;
    }
    ids.push(id);
  }

  return { ids, blockedByLimit };
}

export interface SelectionContext {
  page: number;
  state: string;
  type: string;
  sort: string;
  order: string;
}

/** Only this context is submitted; changing it clears the previous selection. */
export function selectionContextKey(context: SelectionContext): string {
  return [context.page, context.state, context.type, context.sort, context.order].join("\u0000");
}

export function selectionAfterContextChange(
  previousKey: string,
  next: SelectionContext,
  selectedIds: readonly string[],
): string[] {
  return previousKey === selectionContextKey(next) ? [...selectedIds] : [];
}

export function currentPageSelection(
  selectedIds: readonly string[],
  pageIds: readonly string[],
): string[] {
  const page = new Set(pageIds);

  return selectedIds.filter((id) => page.has(id));
}

export interface BulkPreviewPayload {
  preview: CommandPreview[];
  commandPlanHash: string;
  serviceUpdatedAt: number;
  warnings: string[];
}

export interface BulkApplyItem {
  id: string;
  serviceName: string;
  serverName: string;
  type: ServiceType;
  eligible: boolean;
  reasonKey: string | null;
  lastSuccessfulCheckAt: number | null;
  risks: ApplyRiskView[];
  preview: BulkPreviewPayload | null;
}

export interface BulkApplyRequest {
  action: "apply";
  ids: string[];
  confirmations: Array<{
    id: string;
    serviceUpdatedAt: number;
    commandPlanHash: string;
  }>;
}

export interface BulkServiceDetail {
  lastSuccessfulCheckAt: number | null;
  risks: ApplyRiskView[];
  eligibility: {
    eligible: boolean;
    reasonKey: string | null;
  };
}

export interface BulkApplyPreparation {
  items: BulkApplyItem[];
  request: BulkApplyRequest;
  previewIds: string[];
}

const NO_ROLLBACK: ApplyRiskView = {
  code: "noRollback",
  labelKey: "serviceDetail.apply.risk.noRollback",
};

/**
 * Builds everything the bulk apply dialog needs. The selected service details
 * are loaded sequentially (bounded by the 100-id selection cap) so the dialog
 * shows the real last-success timestamp and latest-check risks for every row.
 * Previews are loaded only for rows the server marks as eligible.
 */
export async function prepareBulkApply(
  rows: readonly SelectableService[],
  serverName: string,
  loadDetail: (id: string) => Promise<BulkServiceDetail | null>,
  loadPreview: (id: string) => Promise<BulkPreviewPayload | null>,
): Promise<BulkApplyPreparation> {
  const items: BulkApplyItem[] = [];
  const previewIds: string[] = [];

  for (const row of rows) {
    const detail = await loadDetail(row.id);
    const lastSuccessfulCheckAt = detail?.lastSuccessfulCheckAt ?? null;
    const risks = withNoRollback(detail?.risks ?? []);
    const reasonKey = detail?.eligibility.reasonKey ?? previewIneligibility(row);
    const eligible = detail === null ? reasonKey === null : detail.eligibility.eligible;

    if (!eligible) {
      items.push(toItem(row, serverName, false, reasonKey, lastSuccessfulCheckAt, risks, null));
      continue;
    }

    previewIds.push(row.id);
    const preview = await loadPreview(row.id);
    items.push(
      preview === null
        ? toItem(
            row,
            serverName,
            false,
            "serviceDetail.apply.reason.previewFailed",
            lastSuccessfulCheckAt,
            risks,
            null,
          )
        : toItem(row, serverName, true, null, lastSuccessfulCheckAt, risks, preview),
    );
  }

  return {
    items,
    request: buildBulkApplyRequest(items),
    previewIds,
  };
}

export function buildBulkApplyRequest(
  items: readonly Pick<BulkApplyItem, "id" | "eligible" | "preview">[],
): BulkApplyRequest {
  return {
    action: "apply",
    ids: items.map((item) => item.id),
    confirmations: items.flatMap((item) =>
      item.eligible && item.preview !== null
        ? [
            {
              id: item.id,
              serviceUpdatedAt: item.preview.serviceUpdatedAt,
              commandPlanHash: item.preview.commandPlanHash,
            },
          ]
        : [],
    ),
  };
}

export interface BulkResponseItem {
  id: string;
  outcome: BulkOutcome;
  jobId?: string;
  code?: string;
}

export interface BulkOutcomeItem extends BulkResponseItem {
  name: string;
}

export interface BulkOutcomeSummary {
  batchId: string | null;
  requested: number;
  items: BulkOutcomeItem[];
  counts: Record<BulkOutcome, number>;
  createdCount: number;
  totalMatches: boolean;
}

/**
 * Keeps every per-item API outcome, including skipped/unsupported/failed rows,
 * and exposes a count per outcome plus an explicit total-match flag.
 */
export function summarizeBulkOutcomes(
  requestedIds: readonly string[],
  response: { batchId: string | null; items: readonly BulkResponseItem[] },
  names: Readonly<Record<string, string>>,
): BulkOutcomeSummary {
  const counts = Object.fromEntries(BULK_OUTCOMES.map((outcome) => [outcome, 0])) as Record<
    BulkOutcome,
    number
  >;
  const items = response.items.map((item) => {
    counts[item.outcome] += 1;
    return { ...item, name: names[item.id] ?? item.id };
  });

  return {
    batchId: response.batchId,
    requested: requestedIds.length,
    items,
    counts,
    createdCount: counts.created,
    totalMatches: items.length === requestedIds.length,
  };
}

export function previewIneligibility(row: {
  type: ServiceType;
  state: ServiceState;
}): string | null {
  if (row.type === "container") {
    return "serviceDetail.apply.reason.container";
  }
  if (row.state === "missing") {
    return "serviceDetail.apply.reason.missing";
  }
  if (row.state !== "enabled") {
    return "serviceDetail.apply.reason.notEnabled";
  }

  return null;
}

function toItem(
  row: SelectableService,
  serverName: string,
  eligible: boolean,
  reasonKey: string | null,
  lastSuccessfulCheckAt: number | null,
  risks: ApplyRiskView[],
  preview: BulkPreviewPayload | null,
): BulkApplyItem {
  return {
    id: row.id,
    serviceName: row.name,
    serverName,
    type: row.type,
    eligible,
    reasonKey,
    lastSuccessfulCheckAt,
    risks,
    preview,
  };
}

function withNoRollback(risks: readonly ApplyRiskView[]): ApplyRiskView[] {
  return risks.some((risk) => risk.code === "noRollback") ? [...risks] : [...risks, NO_ROLLBACK];
}

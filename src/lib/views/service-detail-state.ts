import type { CommandPhase, CommandPreview } from "@/lib/domain/command-plan";

export const SERVICE_DETAIL_TABS = ["overview", "checks", "jobs"] as const;
export type ServiceDetailTab = (typeof SERVICE_DETAIL_TABS)[number];

export const BULK_SELECTION_LIMIT = 100;

const RISK_LABEL_KEYS = {
  dirty: "serviceDetail.apply.risk.dirty",
  diverged: "serviceDetail.apply.risk.diverged",
  noRollback: "serviceDetail.apply.risk.noRollback",
} as const;

export type ApplyRiskCode = keyof typeof RISK_LABEL_KEYS;

export interface ApplyRiskView {
  code: ApplyRiskCode;
  labelKey: string;
}

export interface PreviewPhaseGroup {
  phase: CommandPhase;
  mutating: boolean;
  commands: CommandPreview[];
}

export interface ConfigDiffRow {
  field: string;
  before: string;
  after: string;
}

/** Standalone systemd units have no linked repository and expose version commands. */
export function isStandaloneSystemdConfig(config: Record<string, unknown>): boolean {
  const repoPath = config.repoPath;
  return repoPath === undefined || repoPath === null || repoPath === ""
    ? true
    : typeof repoPath === "string" && repoPath.trim().length === 0;
}

export interface BulkSelectionSummary {
  count: number;
  limit: number;
  includesOtherPages: boolean;
  otherPagesExist: boolean;
  atLimit: boolean;
  overLimit: boolean;
}

/** Groups a plan preview into the preflight/mutate/postcheck dialog sections. */
export function groupPreviewByPhase(preview: readonly CommandPreview[]): PreviewPhaseGroup[] {
  const order: CommandPhase[] = ["preflight", "mutate", "postcheck"];

  return order.flatMap((phase) => {
    const commands = preview.filter((command) => command.phase === phase);

    return commands.length === 0 ? [] : [{ phase, mutating: phase === "mutate", commands }];
  });
}

/** Explicit before/after rows for changed config fields, including additions. */
export function configDiffRows(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): ConfigDiffRow[] {
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();

  return fields.flatMap((field) => {
    const beforePresent = Object.hasOwn(before, field);
    const afterPresent = Object.hasOwn(after, field);
    const beforeValue = beforePresent ? serialize(before[field]) : "—";
    const afterValue = afterPresent ? serialize(after[field]) : "—";

    return beforeValue === afterValue ? [] : [{ field, before: beforeValue, after: afterValue }];
  });
}

/**
 * Describes a bulk selection without silently claiming it spans pages. The
 * caller supplies the ids currently rendered and the registry total.
 */
export function bulkSelectionSummary(
  selectedIds: readonly string[],
  pageIds: readonly string[],
  registryTotal: number,
  limit = BULK_SELECTION_LIMIT,
): BulkSelectionSummary {
  const page = new Set(pageIds);
  const pageSelected = selectedIds.filter((id) => page.has(id));

  return {
    count: pageSelected.length,
    limit,
    // Selection is cleared on every page/filter/sort change, so off-page rows
    // are never claimed or submitted.
    includesOtherPages: false,
    otherPagesExist: registryTotal > pageIds.length,
    atLimit: pageSelected.length === limit,
    overLimit: pageSelected.length > limit,
  };
}

export function parseServiceDetailTab(value: unknown): ServiceDetailTab {
  return (SERVICE_DETAIL_TABS as readonly unknown[]).includes(value)
    ? (value as ServiceDetailTab)
    : "overview";
}

/** Canonical tab link; the default overview tab keeps the short URL. */
export function serviceDetailTabHref(id: string, tab: ServiceDetailTab): string {
  const base = `/services/${encodeURIComponent(id)}`;

  return tab === "overview" ? base : `${base}?tab=${tab}`;
}

export function riskLabelKey(code: ApplyRiskCode): string {
  return RISK_LABEL_KEYS[code];
}

function serialize(value: unknown): string {
  return value === undefined ? "—" : (JSON.stringify(value) ?? "—");
}

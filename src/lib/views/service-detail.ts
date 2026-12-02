import type { Service } from "@/lib/domain/service";
import { hydrateService } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import type { ServiceCheckRow } from "@/lib/db/schema";
import type { Database } from "@/lib/db/client";
import { listServiceChecks } from "@/lib/db/repositories/checks";
import { listJobs } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { getServiceRow } from "@/lib/db/repositories/services";
import { toJobDto, type JobDto } from "@/lib/jobs/serialize";
import { toServerDto } from "@/lib/servers/serialize";
import type { ServerDto } from "@/lib/servers/types";
import { buildServiceCommandPlan } from "@/lib/updaters";
import { riskLabelKey, type ApplyRiskCode, type ApplyRiskView } from "./service-detail-state";

export * from "./service-detail-state";

const CHECK_HISTORY_LIMIT = 50;
const JOB_HISTORY_LIMIT = 50;

export interface ServiceApplyEligibility {
  eligible: boolean;
  code: "APPLY_NOT_SUPPORTED" | "PREVIEW_STALE" | null;
  reasonKey: string | null;
}

export interface ServiceDetail {
  service: Service;
  server: ServerDto;
  checks: ServiceCheckRow[];
  jobs: JobDto[];
  /** Latest check that completed successfully (status ok/update_available). */
  lastSuccessfulCheckAt: number | null;
  eligibility: ServiceApplyEligibility;
  risks: ApplyRiskView[];
  now: number;
}

/**
 * Server-side service detail: the hydrated service, its server, bounded check
 * history and job history, plus the values the apply dialog cannot recompute
 * safely on the client (eligibility and risks).
 */
export async function getServiceDetail(db: Database, id: string): Promise<ServiceDetail> {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    throw new UpdaterError("NOT_FOUND", `Service ${id} not found`);
  }

  const service = hydrateService(row);
  const serverRow = getServer(db, service.serverId);
  if (serverRow === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${service.serverId} not found`);
  }

  const checks = listServiceChecks(db, id, CHECK_HISTORY_LIMIT);
  const jobs = listJobs(db, { serviceId: id }, { page: 1, pageSize: JOB_HISTORY_LIMIT }).rows.map(
    toJobDto,
  );

  return {
    service,
    server: toServerDto(serverRow),
    checks,
    jobs,
    lastSuccessfulCheckAt: lastSuccessfulCheckAt(checks),
    eligibility: serviceApplyEligibility(service),
    risks: deriveApplyRisks(service, checks),
    now: Date.now(),
  };
}

/**
 * The UI and bulk API share this single eligibility decision. Container and
 * missing services are named reasons, not generic disabled buttons.
 */
export function serviceApplyEligibility(service: Service): ServiceApplyEligibility {
  if (service.type === "container") {
    return {
      eligible: false,
      code: "APPLY_NOT_SUPPORTED",
      reasonKey: "serviceDetail.apply.reason.container",
    };
  }
  if (service.state === "missing") {
    return {
      eligible: false,
      code: "APPLY_NOT_SUPPORTED",
      reasonKey: "serviceDetail.apply.reason.missing",
    };
  }
  if (service.state !== "enabled") {
    return {
      eligible: false,
      code: "PREVIEW_STALE",
      reasonKey: "serviceDetail.apply.reason.notEnabled",
    };
  }

  try {
    if (buildServiceCommandPlan(service).steps.length === 0) {
      return {
        eligible: false,
        code: "APPLY_NOT_SUPPORTED",
        reasonKey: "serviceDetail.apply.reason.emptyPlan",
      };
    }
  } catch {
    return {
      eligible: false,
      code: "PREVIEW_STALE",
      reasonKey: "serviceDetail.apply.reason.invalidPlan",
    };
  }

  return { eligible: true, code: null, reasonKey: null };
}

/**
 * Derives the dialog's risk notices from the latest stored check details. The
 * no-rollback risk is unconditional: the MVP never promises a rollback.
 */
export function deriveApplyRisks<T extends { details: string }>(
  service: Service,
  checks: readonly T[],
): ApplyRiskView[] {
  const codes: ApplyRiskCode[] = [];
  const latest = checks[0];

  if (service.type !== "container" && latest !== undefined) {
    const details = parseDetails(latest.details);
    if (details !== null) {
      if (hasDirtyWorktree(details)) {
        codes.push("dirty");
      }
      if (hasDivergedBranch(details)) {
        codes.push("diverged");
      }
    }
  }

  codes.push("noRollback");

  return codes.map((code) => ({ code, labelKey: riskLabelKey(code) }));
}

function lastSuccessfulCheckAt(checks: readonly ServiceCheckRow[]): number | null {
  for (const check of checks) {
    if (check.status === "ok" || check.status === "update_available") {
      return check.checkedAt;
    }
  }

  return null;
}

function parseDetails(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);

    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hasDirtyWorktree(details: Record<string, unknown>): boolean {
  if (details.dirty === true) {
    return true;
  }
  const git = isRecord(details.git) ? details.git : null;
  if (git !== null && git.dirty === true) {
    return true;
  }

  return buildServiceDetails(details).some((entry) => entry.dirty === true);
}

function hasDivergedBranch(details: Record<string, unknown>): boolean {
  if (isDiverged(details)) {
    return true;
  }
  const git = isRecord(details.git) ? details.git : null;
  if (git !== null && isDiverged(git)) {
    return true;
  }

  return buildServiceDetails(details).some(isDiverged);
}

function isDiverged(value: Record<string, unknown>): boolean {
  return (
    typeof value.ahead === "number" &&
    value.ahead > 0 &&
    typeof value.behind === "number" &&
    value.behind > 0
  );
}

function buildServiceDetails(details: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(details.buildServices)) {
    return [];
  }

  return details.buildServices.filter(isRecord);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

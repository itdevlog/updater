import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { bulkRateLimiter } from "@/lib/auth/rate-limit";
import { createBatchWithLedger } from "@/lib/db/repositories/jobs";
import { getServiceRow } from "@/lib/db/repositories/services";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import { hydrateService, type Service } from "@/lib/domain/service";
import type { CreateJobInput } from "@/lib/domain/job";
import type { ErrorCode } from "@/lib/errors";
import { getServerRouteContext } from "@/lib/servers/api";
import { buildServiceCommandPlan } from "@/lib/updaters";
import { serviceApplyEligibility } from "@/lib/views/service-detail";
import { bulkServiceSchema, type BulkConfirmation } from "@/lib/validation/service";

type BulkOutcome = "created" | "skipped" | "unsupported" | "failed";

interface BulkItemResult {
  id: string;
  outcome: BulkOutcome;
  jobId?: string;
  code?: ErrorCode;
}

interface PendingItem {
  id: string;
  input: CreateJobInput;
}

type ResolvedItem = PendingItem | { id: string; result: BulkItemResult };

/**
 * Bulk operations report one outcome per requested id. A container or an
 * already-active service cannot reject the whole list, and only jobs that were
 * actually created share the returned batch id.
 */
export const POST = apiHandler(
  { body: bulkServiceSchema, rateLimit: bulkRateLimiter },
  async ({ body }) => {
    const { db } = getServerRouteContext();
    const confirmations = new Map<string, BulkConfirmation>(
      (body.confirmations ?? []).map((confirmation) => [confirmation.id, confirmation]),
    );
    const resolved = body.ids.map((id): ResolvedItem => {
      return body.action === "check"
        ? resolveCheck(db, id)
        : resolveApply(db, id, confirmations.get(id));
    });
    const pending = resolved.filter(isPending);

    // Every request with items gets a batch id and ledger, even when no job is
    // created. This keeps skipped/unsupported/failed outcomes available at
    // `/jobs?batchId=` instead of losing them with the HTTP response.
    if (resolved.length === 0) {
      return jsonOk({ batchId: null, items: [] });
    }

    const batch = createBatchWithLedger(
      db,
      pending.map((item) => item.input),
      (_batchId, enqueued) =>
        materialize(resolved, enqueued).map((item) => ({
          serviceId: item.id,
          outcome: item.outcome,
          jobId: item.jobId ?? null,
          code: item.code ?? null,
        })),
    );

    return jsonOk({ batchId: batch.batchId, items: materialize(resolved, batch.items) });
  },
);

function materialize(
  resolved: readonly ResolvedItem[],
  enqueued: ReturnType<typeof createBatchWithLedger>["items"],
): BulkItemResult[] {
  let pendingIndex = 0;

  return resolved.map((item): BulkItemResult => {
    if (!isPending(item)) {
      return item.result;
    }

    const result = enqueued[pendingIndex];
    pendingIndex += 1;
    if (result === undefined) {
      return { id: item.id, outcome: "failed", code: "INTERNAL" };
    }

    return {
      id: item.id,
      outcome: result.outcome === "created" ? "created" : "skipped",
      jobId: result.job.id,
    };
  });
}

function resolveCheck(
  db: ReturnType<typeof getServerRouteContext>["db"],
  id: string,
): ResolvedItem {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    return failed(id, "NOT_FOUND");
  }
  if (row.state !== "enabled") {
    return { id, result: { id, outcome: "skipped" } };
  }

  return {
    id,
    input: { kind: "check", serverId: row.serverId, serviceId: row.id },
  };
}

function resolveApply(
  db: ReturnType<typeof getServerRouteContext>["db"],
  id: string,
  confirmation: BulkConfirmation | undefined,
): ResolvedItem {
  const row = getServiceRow(db, id);
  if (row === undefined) {
    return failed(id, "NOT_FOUND");
  }

  let service: Service;
  try {
    service = hydrateService(row);
  } catch {
    return failed(id, "CONFIG_INVALID");
  }

  const eligibility = serviceApplyEligibility(service);
  if (!eligibility.eligible) {
    return {
      id,
      result: {
        id,
        outcome: eligibility.code === "APPLY_NOT_SUPPORTED" ? "unsupported" : "skipped",
        ...(eligibility.code === null ? {} : { code: eligibility.code }),
      },
    };
  }
  if (confirmation === undefined || confirmation.serviceUpdatedAt !== row.updatedAt) {
    return failed(id, "PREVIEW_STALE");
  }

  let commandPlan;
  try {
    commandPlan = buildServiceCommandPlan(service);
  } catch {
    return failed(id, "PREVIEW_STALE");
  }
  const commandPlanHash = hashCommandPlan(commandPlan);
  if (commandPlanHash !== confirmation.commandPlanHash || commandPlan.steps.length === 0) {
    return failed(id, "PREVIEW_STALE");
  }

  return {
    id,
    input: {
      kind: "apply",
      serverId: service.serverId,
      serviceId: service.id,
      payload: {
        serviceUpdatedAt: row.updatedAt,
        configSnapshot: service.config,
        commandPlan,
        commandPlanHash,
      },
    },
  };
}

function failed(id: string, code: ErrorCode): ResolvedItem {
  return { id, result: { id, outcome: "failed", code } };
}

function isPending(item: ResolvedItem): item is PendingItem {
  return "input" in item;
}

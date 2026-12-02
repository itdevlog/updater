import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { bulkRateLimiter } from "@/lib/auth/rate-limit";
import { createBatchWithLedger, type BatchItemRecord } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { listEnabledServices } from "@/lib/db/repositories/services";
import type { CreateJobInput } from "@/lib/domain/job";
import type { Service } from "@/lib/domain/service";
import type { ErrorCode } from "@/lib/errors";
import { UpdaterError } from "@/lib/errors";
import { getServerRouteContext, requireConfirmedFingerprint } from "@/lib/servers/api";
import { buildServicePlanPreview } from "@/lib/updaters";
import { serverIdSchema } from "@/lib/validation/server";

type UpdateAllOutcome = "created" | "skipped" | "unsupported" | "failed";

interface UpdateAllItem {
  id: string;
  outcome: UpdateAllOutcome;
  jobId?: string;
  code?: ErrorCode;
}

interface PendingUpdateItem {
  id: string;
  service: Service;
  input: CreateJobInput;
}

type ResolvedItem = PendingUpdateItem | { id: string; result: UpdateAllItem };

function isPending(item: ResolvedItem): item is PendingUpdateItem {
  return "input" in item;
}

/**
 * Reachable server-wide "update all available services" action. Plans are built
 * on the server from the persisted service snapshot, so every queued apply has
 * an immutable command plan and stale/TOFU checks still run in the worker.
 * Nothing is applied automatically; the administrator explicitly confirms here.
 */
export const POST = apiHandler(
  { params: serverIdSchema, rateLimit: bulkRateLimiter },
  async ({ params }) => {
    const { db } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    // Fail closed before enqueueing: an unconfirmed host key never reaches work.
    requireConfirmedFingerprint(server);

    const resolved = listEnabledServices(db, server.id).map((service) => resolveService(service));
    const pending = resolved.filter(isPending);

    if (resolved.length === 0) {
      return jsonOk({ batchId: null, items: [] });
    }

    const batch = createBatchWithLedger(
      db,
      pending.map((item) => item.input),
      (_batchId, enqueued) =>
        materialize(resolved, enqueued).map((item): BatchItemRecord => ({
          serviceId: item.id,
          outcome: item.outcome,
          jobId: item.jobId ?? null,
          code: item.code ?? null,
        })),
    );

    return jsonOk({
      batchId: batch.batchId,
      items: materialize(resolved, batch.items),
    });
  },
);

function resolveService(service: Service): ResolvedItem {
  if (service.type === "container") {
    return {
      id: service.id,
      result: { id: service.id, outcome: "unsupported", code: "APPLY_NOT_SUPPORTED" },
    };
  }
  if (!service.updateAvailable && service.status !== "update_available") {
    return { id: service.id, result: { id: service.id, outcome: "skipped" } };
  }

  let preview;
  try {
    preview = buildServicePlanPreview(service);
  } catch {
    return {
      id: service.id,
      result: { id: service.id, outcome: "failed", code: "PREVIEW_STALE" },
    };
  }
  if (preview.commandPlan.steps.length === 0) {
    return {
      id: service.id,
      result: { id: service.id, outcome: "unsupported", code: "APPLY_NOT_SUPPORTED" },
    };
  }

  return {
    id: service.id,
    service,
    input: {
      kind: "apply",
      serverId: service.serverId,
      serviceId: service.id,
      payload: {
        serviceUpdatedAt: preview.serviceUpdatedAt,
        configSnapshot: service.config,
        commandPlan: preview.commandPlan,
        commandPlanHash: preview.commandPlanHash,
      },
    },
  };
}

function materialize(
  resolved: readonly ResolvedItem[],
  enqueued: ReturnType<typeof createBatchWithLedger>["items"],
): UpdateAllItem[] {
  let pendingIndex = 0;

  return resolved.map((item): UpdateAllItem => {
    if (!("input" in item)) {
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

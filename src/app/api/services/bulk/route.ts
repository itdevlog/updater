import type { NextResponse } from "next/server";

import {
  jsonError,
  jsonOk,
  jsonValidationError,
  readJsonBody,
  toErrorResponse,
} from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createBatch } from "@/lib/db/repositories/jobs";
import { getServiceRow } from "@/lib/db/repositories/services";
import type { CreateJobInput } from "@/lib/domain/job";
import { hasActiveJobForService } from "@/lib/jobs/queue";
import { bulkActionSchema } from "@/lib/validation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deduplicates service ids while preserving the administrator's order. */
function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/**
 * Queues check or apply jobs for several services under one `batchId`.
 *
 * Apply is rejected as a whole when any service is a standalone container or
 * is not enabled, so a bulk request never partially updates a selection the
 * administrator believed was valid. Services that already have an active job
 * are skipped and reported in `skipped`; the rest still run.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = bulkActionSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const db = getDb();
    const ids = uniqueIds(parsed.data.ids);
    const services = ids.map((id) => getServiceRow(db, id));
    if (services.some((service) => service === undefined)) {
      return jsonError("NOT_FOUND", "One or more services were not found", 404);
    }

    const action = parsed.data.action;
    for (const service of services) {
      if (service === undefined) {
        continue;
      }
      if (action === "apply") {
        if (service.type === "container") {
          return jsonError(
            "VALIDATION_ERROR",
            `Service "${service.name}" is a standalone container and cannot be updated automatically`,
            409,
          );
        }
        if (service.state !== "enabled") {
          return jsonError(
            "VALIDATION_ERROR",
            `Enable service "${service.name}" before applying updates`,
            409,
          );
        }
      }
    }

    const skipped: string[] = [];
    const inputs: CreateJobInput[] = [];
    for (const service of services) {
      if (service === undefined) {
        continue;
      }
      if (hasActiveJobForService(db, service.id)) {
        skipped.push(service.id);
        continue;
      }

      inputs.push({
        kind: action,
        serverId: service.serverId,
        serviceId: service.id,
        createdBy: "user",
      });
    }

    const { batchId, jobs } = createBatch(db, inputs);

    return jsonOk({ batchId, jobs, skipped }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

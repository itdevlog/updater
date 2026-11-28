import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createJob } from "@/lib/db/repositories/jobs";
import { getServiceRow } from "@/lib/db/repositories/services";
import { hasActiveJobForServer, hasActiveJobForService } from "@/lib/jobs/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServiceCheckRouteContext {
  params: Promise<{ id: string }>;
}

/** Queues a read-only update check for one service. */
export async function POST(
  request: Request,
  context: ServiceCheckRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    const service = getServiceRow(db, id);
    if (service === undefined) {
      return jsonError("NOT_FOUND", "Service not found", 404);
    }

    if (hasActiveJobForService(db, service.id) || hasActiveJobForServer(db, service.serverId)) {
      return jsonError("VALIDATION_ERROR", "A job is already active for this service", 409);
    }

    const job = createJob(db, {
      kind: "check",
      serverId: service.serverId,
      serviceId: service.id,
      createdBy: "user",
    });

    return jsonOk({ job }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

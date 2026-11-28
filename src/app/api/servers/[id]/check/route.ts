import type { NextResponse } from "next/server";
import { z } from "zod";

import {
  jsonError,
  jsonOk,
  jsonValidationError,
  toErrorResponse,
} from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createJob } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { getServiceRow } from "@/lib/db/repositories/services";
import {
  hasActiveJobForServer,
  hasActiveJobForService,
} from "@/lib/jobs/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const checkBodySchema = z
  .object({
    serviceId: z.string().trim().min(1, "serviceId must not be empty").optional(),
  })
  .strict();

export interface ServerCheckRouteContext {
  params: Promise<{ id: string }>;
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function conflict(message: string): NextResponse {
  return jsonError("VALIDATION_ERROR", message, 409);
}

/**
 * Queues a check for every enabled service on the server, or for one service
 * when `serviceId` is supplied.
 */
export async function POST(
  request: Request,
  context: ServerCheckRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    const server = getServer(db, id);
    if (server === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    const body = await readBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = checkBodySchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const serviceId = parsed.data.serviceId;
    if (serviceId !== undefined) {
      const service = getServiceRow(db, serviceId);
      if (service === undefined || service.serverId !== id) {
        return jsonError("NOT_FOUND", "Service not found on this server", 404);
      }
      if (hasActiveJobForService(db, serviceId) || hasActiveJobForServer(db, id)) {
        return conflict("A job is already active for this service");
      }
    } else if (hasActiveJobForServer(db, id)) {
      return conflict("A job is already active for this server");
    }

    const job = createJob(db, {
      kind: "check",
      serverId: id,
      serviceId,
      createdBy: "user",
    });

    return jsonOk({ job }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

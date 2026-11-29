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
import { setServiceState } from "@/lib/db/repositories/services";
import { serviceStateSchema } from "@/lib/validation/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServiceStateRouteContext {
  params: Promise<{ id: string }>;
}

/** Enables, disables or ignores a service. */
export async function POST(
  request: Request,
  context: ServiceStateRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = serviceStateSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const service = setServiceState(getDb(), id, parsed.data.state);

    return jsonOk({ service });
  } catch (error) {
    return toErrorResponse(error);
  }
}

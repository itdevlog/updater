import type { NextResponse } from "next/server";

import { jsonOk, toErrorResponse } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { getService } from "@/lib/db/repositories/services";
import { strategyFor } from "@/lib/updaters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServicePreviewRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Returns the exact commands an apply would run. Preview is read-only and
 * available for any service state, including disabled or missing services.
 */
export async function GET(
  _request: Request,
  context: ServicePreviewRouteContext,
): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const service = getService(getDb(), id);
    const preview = strategyFor(service).preview(service);

    return jsonOk({ preview });
  } catch (error) {
    return toErrorResponse(error);
  }
}

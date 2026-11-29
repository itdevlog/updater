import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface JobRouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: JobRouteContext): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const job = getJob(getDb(), id);
    if (job === undefined) {
      return jsonError("NOT_FOUND", "Job not found", 404);
    }
    return jsonOk({ job });
  } catch (error) {
    return toErrorResponse(error);
  }
}

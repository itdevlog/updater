import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createJob } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { hasActiveJobForServer } from "@/lib/jobs/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServerAptCheckRouteContext {
  params: Promise<{ id: string }>;
}

/** Queues a server-wide apt update check. */
export async function POST(
  request: Request,
  context: ServerAptCheckRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    if (getServer(db, id) === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    if (hasActiveJobForServer(db, id)) {
      return jsonError("VALIDATION_ERROR", "A job is already active for this server", 409);
    }

    const job = createJob(db, {
      kind: "apt_check",
      serverId: id,
      createdBy: "user",
    });

    return jsonOk({ job }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

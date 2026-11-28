import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createJob } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { hasActiveJobForServer } from "@/lib/jobs/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServerScanRouteContext {
  params: Promise<{ id: string }>;
}

/** Queues a full discovery scan for one server. */
export async function POST(
  request: Request,
  context: ServerScanRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    const server = getServer(db, id);
    if (server === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }
    if (server.hostKeyFingerprint === null) {
      throw new UpdaterError(
        "HOST_KEY_UNCONFIRMED",
        "Confirm the server host key fingerprint before scanning",
      );
    }
    if (hasActiveJobForServer(db, id)) {
      return jsonError(
        "VALIDATION_ERROR",
        "A job is already active for this server",
        409,
      );
    }

    const job = createJob(db, { kind: "scan", serverId: id, createdBy: "user" });
    return jsonOk({ job }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

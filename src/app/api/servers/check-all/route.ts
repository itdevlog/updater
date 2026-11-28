import type { NextResponse } from "next/server";

import { jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createBatch, hasActiveJobForServerKind } from "@/lib/db/repositories/jobs";
import { listServers } from "@/lib/db/repositories/servers";
import type { CreateJobInput } from "@/lib/domain/job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface CheckAllSkipped {
  check: number;
  aptCheck: number;
}

/**
 * Queues a `check` for every server and, only where apt is available, an
 * `apt_check`. Servers that already have a queued or running job of the same
 * kind are skipped so the action never duplicates work. Every created job
 * shares one batch id and is attributed to the user.
 *
 * This endpoint never scans or applies updates: applying stays a separate,
 * explicitly confirmed action.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const db = getDb();
    const inputs: CreateJobInput[] = [];
    const skipped: CheckAllSkipped = { check: 0, aptCheck: 0 };

    for (const server of listServers(db)) {
      if (hasActiveJobForServerKind(db, server.id, "check")) {
        skipped.check += 1;
      } else {
        inputs.push({ kind: "check", serverId: server.id, createdBy: "user" });
      }

      if (!server.aptAvailable) {
        continue;
      }
      if (hasActiveJobForServerKind(db, server.id, "apt_check")) {
        skipped.aptCheck += 1;
      } else {
        inputs.push({ kind: "apt_check", serverId: server.id, createdBy: "user" });
      }
    }

    const { batchId, jobs } = createBatch(db, inputs);

    return jsonOk({ batchId, jobs, skipped }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

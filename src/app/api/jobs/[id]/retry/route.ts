import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { createJob, getJob } from "@/lib/db/repositories/jobs";
import { isJobKind, type JobResultStatus } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RETRYABLE_STATUSES: ReadonlySet<string> = new Set<JobResultStatus>([
  "failed",
  "interrupted",
  "cancelled",
]);

export interface JobRetryRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Creates a new queued job with the same kind, server and service. The original
 * batch id is deliberately not copied: a single retry is not part of the old
 * batch, so it must not distort that batch's progress.
 */
export async function POST(request: Request, context: JobRetryRouteContext): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    const job = getJob(db, id);
    if (job === undefined) {
      return jsonError("NOT_FOUND", "Job not found", 404);
    }
    if (!RETRYABLE_STATUSES.has(job.status)) {
      return jsonError(
        "VALIDATION_ERROR",
        "Only failed, interrupted, or cancelled jobs can be retried",
        409,
      );
    }
    if (!isJobKind(job.kind)) {
      throw new UpdaterError("INTERNAL", `Job has unknown kind "${job.kind}"`);
    }

    const retried = createJob(db, {
      kind: job.kind,
      serverId: job.serverId,
      serviceId: job.serviceId ?? undefined,
      createdBy: "user",
    });

    return jsonOk({ job: retried }, { status: 202 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

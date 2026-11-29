import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import { getJob } from "@/lib/db/repositories/jobs";
import { isJobKind, type JobKind } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import { jobLogBus } from "@/lib/jobs/bus";
import { cancelQueuedJob } from "@/lib/jobs/queue";
import { getRuntime } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CANCELLABLE_KINDS: ReadonlySet<JobKind> = new Set(["scan", "check", "apt_check"]);

export interface JobCancelRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Cancels a queued or running scan/check job. Apply jobs are immutable once
 * queued, and finished jobs cannot be cancelled again.
 */
export async function POST(
  request: Request,
  context: JobCancelRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    const job = getJob(db, id);
    if (job === undefined) {
      return jsonError("NOT_FOUND", "Job not found", 404);
    }
    if (!isJobKind(job.kind) || !CANCELLABLE_KINDS.has(job.kind)) {
      throw new UpdaterError("JOB_NOT_CANCELLABLE", `Job kind "${job.kind}" cannot be cancelled`);
    }

    if (job.status === "queued") {
      if (!cancelQueuedJob(db, id, Date.now())) {
        throw new UpdaterError("JOB_NOT_CANCELLABLE", "Job is no longer queued");
      }
      (getRuntime()?.bus ?? jobLogBus).publishEnd(id);
      return jsonOk({ job: getJob(db, id) });
    }

    if (job.status !== "running") {
      throw new UpdaterError("JOB_NOT_CANCELLABLE", "Job is not active");
    }

    const runtime = getRuntime();
    if (runtime === undefined) {
      return jsonError("INTERNAL", "Job worker is not running", 503);
    }
    if (!runtime.worker.cancel(id)) {
      throw new UpdaterError("JOB_NOT_CANCELLABLE", "Job is no longer running");
    }

    return jsonOk({ job: getJob(db, id) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { cancelQueuedJob, getJob, requestRunningCancellation } from "@/lib/db/repositories/jobs";
import { UpdaterError } from "@/lib/errors";
import { toJobDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { jobIdSchema } from "@/lib/validation/job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = apiHandler(
  { params: jobIdSchema, rateLimit: mutationRateLimiter },
  async ({ params }) => {
    const { db } = getServerRouteContext();
    const job = getJob(db, params.id);

    if (job === undefined) {
      throw new UpdaterError("NOT_FOUND", `Job ${params.id} not found`);
    }

    const now = Date.now();

    if (job.status === "queued" && cancelQueuedJob(db, job.id, now)) {
      return cancelledResponse(db, job.id);
    }

    // A queued job may have been claimed between the read and the atomic
    // update. Re-read it and apply the running policy to the current state.
    const latest = getJob(db, job.id);
    if (latest === undefined) {
      throw new UpdaterError("NOT_FOUND", `Job ${params.id} not found`);
    }

    if (latest.status === "running") {
      if (requestRunningCancellation(db, latest.id, now)) {
        return cancelledResponse(db, latest.id);
      }
    }

    throw new UpdaterError(
      "JOB_NOT_CANCELLABLE",
      `Job ${job.id} is not queued or a cancellable running job`,
    );
  },
);

function cancelledResponse(
  db: ReturnType<typeof getServerRouteContext>["db"],
  id: string,
): Response {
  const updated = getJob(db, id);
  if (updated === undefined) {
    throw new UpdaterError("NOT_FOUND", `Job ${id} not found`);
  }

  return jsonOk({ job: toJobDto(updated) });
}

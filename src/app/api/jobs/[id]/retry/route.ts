import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { enqueueJob, getJob } from "@/lib/db/repositories/jobs";
import { isJobKind, isTerminalJobStatus } from "@/lib/domain/job";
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
    if (!isTerminalJobStatus(job.status)) {
      throw new UpdaterError("VALIDATION_ERROR", "Only a terminal job can be retried");
    }
    if (job.kind === "apply" || job.kind === "apt_apply") {
      throw new UpdaterError(
        "APPLY_RETRY_REQUIRES_PREVIEW",
        "Apply jobs are not idempotent; run a new check/preview and confirm it again",
      );
    }
    if (!isJobKind(job.kind)) {
      throw new UpdaterError("VALIDATION_ERROR", `Job ${job.id} has an unknown kind`);
    }

    const result = enqueueJob(db, {
      kind: job.kind,
      serverId: job.serverId,
      serviceId: job.serviceId,
      createdBy: "user",
    });

    // A conflicting active operation is returned as `duplicate`, matching the
    // existing enqueue contract. The old terminal job is never modified.
    return jsonOk({
      outcome: result.outcome,
      retryOf: job.id,
      job: toJobDto(result.job),
    });
  },
);

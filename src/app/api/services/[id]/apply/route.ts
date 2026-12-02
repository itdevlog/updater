import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { getService } from "@/lib/db/repositories/services";
import { hashCommandPlan } from "@/lib/domain/command-plan";
import { UpdaterError } from "@/lib/errors";
import { toJobDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { buildServiceCommandPlan } from "@/lib/updaters";
import { serviceApplySchema, serviceIdSchema } from "@/lib/validation/service";

export const POST = apiHandler(
  {
    params: serviceIdSchema,
    body: serviceApplySchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db } = getServerRouteContext();
    const service = getService(db, params.id);

    if (service.state !== "enabled") {
      throw new UpdaterError(
        "PREVIEW_STALE",
        "Service is no longer enabled; request a new preview",
      );
    }
    if (service.type === "container") {
      throw new UpdaterError(
        "APPLY_NOT_SUPPORTED",
        "Standalone container updates are read-only and cannot be applied",
      );
    }

    const commandPlan = buildServiceCommandPlan(service);
    const commandPlanHash = hashCommandPlan(commandPlan);

    if (service.updatedAt !== body.serviceUpdatedAt || commandPlanHash !== body.commandPlanHash) {
      throw new UpdaterError(
        "PREVIEW_STALE",
        "The service configuration changed since the preview; request a new preview",
      );
    }
    if (commandPlan.steps.length === 0) {
      throw new UpdaterError("APPLY_NOT_SUPPORTED", "This service has no applicable update plan");
    }

    const result = enqueueJob(db, {
      kind: "apply",
      serverId: service.serverId,
      serviceId: service.id,
      payload: {
        serviceUpdatedAt: service.updatedAt,
        configSnapshot: service.config,
        commandPlan,
        commandPlanHash,
      },
    });

    return jsonOk({ outcome: result.outcome, job: toJobDto(result.job) });
  },
);

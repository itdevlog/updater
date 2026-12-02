import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { getService } from "@/lib/db/repositories/services";
import { toJobDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { serviceIdSchema } from "@/lib/validation/service";

export const POST = apiHandler(
  { params: serviceIdSchema, rateLimit: mutationRateLimiter },
  async ({ params }) => {
    const { db } = getServerRouteContext();
    const service = getService(db, params.id);
    const result = enqueueJob(db, {
      kind: "check",
      serverId: service.serverId,
      serviceId: service.id,
    });

    return jsonOk({ outcome: result.outcome, job: toJobDto(result.job) });
  },
);

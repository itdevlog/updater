import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { enqueueJob } from "@/lib/db/repositories/jobs";
import { getServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { toJobDto } from "@/lib/jobs/serialize";
import { getServerRouteContext } from "@/lib/servers/api";
import { serverIdSchema } from "@/lib/validation/server";

export const POST = apiHandler(
  {
    params: serverIdSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params }) => {
    const { db } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    const result = enqueueJob(db, {
      kind: "apt_check",
      serverId: server.id,
    });

    return jsonOk({ outcome: result.outcome, job: toJobDto(result.job) });
  },
);

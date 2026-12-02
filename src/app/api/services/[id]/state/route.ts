import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { setServiceState } from "@/lib/db/repositories/services";
import { getServerRouteContext } from "@/lib/servers/api";
import { serviceIdSchema, serviceStateSchema } from "@/lib/validation/service";

export const POST = apiHandler(
  {
    params: serviceIdSchema,
    body: serviceStateSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db } = getServerRouteContext();
    const service = setServiceState(db, params.id, body.state);

    return jsonOk({ service });
  },
);

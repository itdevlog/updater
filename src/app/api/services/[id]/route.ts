import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getServerRouteContext } from "@/lib/servers/api";
import { deleteServiceIfNotEnabled, updateServiceDetails } from "@/lib/db/repositories/services";
import { UpdaterError } from "@/lib/errors";
import { getServiceDetail } from "@/lib/views/service-detail";
import { serviceIdSchema, servicePatchSchema } from "@/lib/validation/service";

export const GET = apiHandler({ params: serviceIdSchema }, async ({ params }) => {
  const { db } = getServerRouteContext();

  return jsonOk(await getServiceDetail(db, params.id));
});

export const PATCH = apiHandler(
  {
    params: serviceIdSchema,
    body: servicePatchSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db } = getServerRouteContext();

    try {
      return jsonOk({ service: updateServiceDetails(db, params.id, body) });
    } catch (error) {
      // A type-specific config parse failure is client input, not a server
      // configuration failure. NOT_FOUND keeps its own mapping.
      if (error instanceof UpdaterError && error.code === "CONFIG_INVALID") {
        throw new UpdaterError("VALIDATION_ERROR", "Invalid service config", { cause: error });
      }
      throw error;
    }
  },
);

export const DELETE = apiHandler(
  { params: serviceIdSchema, rateLimit: mutationRateLimiter },
  async ({ params }) => {
    const { db } = getServerRouteContext();

    if (!deleteServiceIfNotEnabled(db, params.id)) {
      throw new UpdaterError("NOT_FOUND", `Service ${params.id} not found`);
    }

    return jsonOk({ ok: true });
  },
);

import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getServerRouteContext } from "@/lib/servers/api";
import { getService } from "@/lib/db/repositories/services";
import { parseServiceConfig } from "@/lib/domain/service-config";
import type { Service } from "@/lib/domain/service";
import { UpdaterError } from "@/lib/errors";
import { buildServicePlanPreview } from "@/lib/updaters";
import { unsavedServicePreviewSchema } from "@/lib/validation/service";

export const POST = apiHandler(
  {
    body: unsavedServicePreviewSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ body }) => {
    const { db } = getServerRouteContext();
    const service = getService(db, body.serviceId);

    let config: Service["config"];
    try {
      config = parseServiceConfig(service.type, body.config);
    } catch {
      throw new UpdaterError("VALIDATION_ERROR", "Invalid unsaved service config");
    }

    const candidate = { ...service, config } as Service;

    return jsonOk(buildServicePlanPreview(candidate));
  },
);

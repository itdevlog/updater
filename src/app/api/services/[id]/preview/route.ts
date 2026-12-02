import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { getServerRouteContext } from "@/lib/servers/api";
import { getService } from "@/lib/db/repositories/services";
import { buildServicePlanPreview } from "@/lib/updaters";
import { serviceIdSchema } from "@/lib/validation/service";

export const GET = apiHandler({ params: serviceIdSchema }, async ({ params }) => {
  const { db } = getServerRouteContext();
  const service = getService(db, params.id);

  return jsonOk(buildServicePlanPreview(service));
});

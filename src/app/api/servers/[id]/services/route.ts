import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { getServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { getServerRouteContext } from "@/lib/servers/api";
import { serverIdSchema } from "@/lib/validation/server";
import { listServerServicesPage, serverServicesQuerySchema } from "@/lib/views/server-detail";

export const GET = apiHandler(
  { params: serverIdSchema, query: serverServicesQuerySchema },
  async ({ params, query }) => {
    const { db } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    return jsonOk(listServerServicesPage(db, server.id, query));
  },
);

import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { probeRateLimiter } from "@/lib/auth/rate-limit";
import { getServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { probeServer } from "@/lib/ssh/connection";
import { getServerRouteContext } from "@/lib/servers/api";
import { serverIdSchema } from "@/lib/validation/server";

export const POST = apiHandler(
  {
    params: serverIdSchema,
    rateLimit: {
      limiter: probeRateLimiter,
      key: ({ ip }) => ip,
    },
  },
  async ({ params }) => {
    const { db } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    const { fingerprint } = await probeServer({
      host: server.host,
      port: server.port,
      username: server.username,
    });

    return jsonOk({
      fingerprint,
      currentFingerprint: server.hostKeyFingerprint,
    });
  },
);

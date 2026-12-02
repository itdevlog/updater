import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createServer, listServers } from "@/lib/db/repositories/servers";
import { resolveKeyPath } from "@/lib/ssh/keys";
import {
  getServerRouteContext,
  rethrowConstraint,
  verifyServerConnection,
} from "@/lib/servers/api";
import { toServerDto } from "@/lib/servers/serialize";
import { serverCreateSchema } from "@/lib/validation/server";

export const GET = apiHandler({}, async () => {
  const { db } = getServerRouteContext();

  return jsonOk({ servers: listServers(db).map(toServerDto) });
});

export const POST = apiHandler(
  { body: serverCreateSchema, rateLimit: mutationRateLimiter },
  async ({ body }) => {
    const { db, keysDir } = getServerRouteContext();
    const { hostKeyFingerprint, ...input } = body;

    resolveKeyPath(keysDir, input.keyFile);

    const fingerprint = await verifyServerConnection({ ...input, hostKeyFingerprint }, keysDir);

    try {
      const server = createServer(db, {
        ...input,
        hostKeyFingerprint: fingerprint,
      });

      return jsonOk({ server: toServerDto(server) });
    } catch (error) {
      return rethrowConstraint(error);
    }
  },
);

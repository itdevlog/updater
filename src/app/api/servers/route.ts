import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createServer, listServers } from "@/lib/db/repositories/servers";
import { withKeyLock } from "@/lib/ssh/key-lock";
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
    const { db, keysDir, keyPassphrase } = getServerRouteContext();
    const { hostKeyFingerprint, ...input } = body;

    const server = await withKeyLock(input.keyFile, async () => {
      resolveKeyPath(keysDir, input.keyFile);

      const fingerprint = await verifyServerConnection(
        { ...input, hostKeyFingerprint },
        keysDir,
        keyPassphrase,
      );

      try {
        return createServer(db, {
          ...input,
          hostKeyFingerprint: fingerprint,
        });
      } catch (error) {
        return rethrowConstraint(error);
      }
    });

    return jsonOk({ server: toServerDto(server) });
  },
);

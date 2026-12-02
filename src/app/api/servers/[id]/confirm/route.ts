import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getServer, setServerFingerprint, updateServerStatus } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { getServerRouteContext, verifyServerConnection } from "@/lib/servers/api";
import { toServerDto } from "@/lib/servers/serialize";
import { withKeyLock } from "@/lib/ssh/key-lock";
import { serverConfirmSchema, serverIdSchema } from "@/lib/validation/server";

export const POST = apiHandler(
  {
    params: serverIdSchema,
    body: serverConfirmSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db, keysDir, keyPassphrase } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    const updated = await withKeyLock(server.keyFile, async () => {
      const fingerprint = await verifyServerConnection(
        {
          host: server.host,
          port: server.port,
          username: server.username,
          keyFile: server.keyFile,
          hostKeyFingerprint: body.hostKeyFingerprint,
        },
        keysDir,
        keyPassphrase,
      );

      setServerFingerprint(db, server.id, fingerprint);
      // Successful probe/confirm is real persisted evidence that supersedes a
      // historical HOST_KEY_MISMATCH without clearing job history.
      return updateServerStatus(db, server.id, {
        status: "online",
        lastSeenAt: Date.now(),
        lastError: null,
      });
    });

    return jsonOk({ server: toServerDto(updated) });
  },
);

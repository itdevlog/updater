import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { getServer, setServerFingerprint, updateServerStatus } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { withKeyLock } from "@/lib/ssh/key-lock";
import { resolveServerPassword } from "@/lib/ssh/server-password";
import { getServerRouteContext, verifyServerConnection } from "@/lib/servers/api";
import { toServerDto } from "@/lib/servers/serialize";
import { serverConfirmSchema, serverIdSchema } from "@/lib/validation/server";

export const POST = apiHandler(
  {
    params: serverIdSchema,
    body: serverConfirmSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db, keysDir, keyPassphrase, keyEncryptionSecret } = getServerRouteContext();
    const server = getServer(db, params.id);

    if (server === undefined) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    const password = resolveServerPassword(server, keyEncryptionSecret);
    const verify = async () =>
      verifyServerConnection(
        {
          host: server.host,
          port: server.port,
          username: server.username,
          authMethod: server.authMethod === "password" ? "password" : "key",
          keyFile: server.keyFile,
          ...(password === undefined ? {} : { password }),
          hostKeyFingerprint: body.hostKeyFingerprint,
        },
        keysDir,
        keyPassphrase,
      );

    const authenticateAndPersist = async () => {
      const fingerprint = await verify();

      setServerFingerprint(db, server.id, fingerprint);
      // Successful probe/confirm is real persisted evidence that supersedes a
      // historical HOST_KEY_MISMATCH without clearing job history.
      return updateServerStatus(db, server.id, {
        status: "online",
        lastSeenAt: Date.now(),
        lastError: null,
      });
    };

    const updated =
      server.authMethod === "password" || server.keyFile === null
        ? await authenticateAndPersist()
        : await withKeyLock(server.keyFile, authenticateAndPersist);

    return jsonOk({ server: toServerDto(updated) });
  },
);

import { nanoid } from "nanoid";
import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { createServer, listServers } from "@/lib/db/repositories/servers";
import { withKeyLock } from "@/lib/ssh/key-lock";
import { resolveKeyPath } from "@/lib/ssh/keys";
import { encryptPassword } from "@/lib/ssh/password-crypto";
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
    const { db, keysDir, keyPassphrase, keyEncryptionSecret } = getServerRouteContext();
    const { hostKeyFingerprint, name, host, port, username, authMethod, tags } = body;

    if (authMethod === "password") {
      const password = body.password as string;
      const id = nanoid();
      const fingerprint = await verifyServerConnection(
        {
          host,
          port,
          username,
          authMethod: "password",
          password,
          hostKeyFingerprint,
        },
        keysDir,
        keyPassphrase,
      );
      try {
        const server = createServer(db, {
          id,
          name,
          host,
          port,
          username,
          authMethod: "password",
          keyFile: null,
          passwordEncrypted: encryptPassword(id, password, keyEncryptionSecret),
          hostKeyFingerprint: fingerprint,
          tags,
        });

        return jsonOk({ server: toServerDto(server) });
      } catch (error) {
        return rethrowConstraint(error);
      }
    }

    const keyFile = body.keyFile as string;
    const server = await withKeyLock(keyFile, async () => {
      resolveKeyPath(keysDir, keyFile);

      const fingerprint = await verifyServerConnection(
        {
          host,
          port,
          username,
          authMethod: "key",
          keyFile,
          hostKeyFingerprint,
        },
        keysDir,
        keyPassphrase,
      );

      try {
        return createServer(db, {
          name,
          host,
          port,
          username,
          authMethod: "key",
          keyFile,
          passwordEncrypted: null,
          hostKeyFingerprint: fingerprint,
          tags,
        });
      } catch (error) {
        return rethrowConstraint(error);
      }
    });

    return jsonOk({ server: toServerDto(server) });
  },
);

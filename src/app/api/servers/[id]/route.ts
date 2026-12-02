import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import { deleteServer, getServer, updateServer } from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { resolveKeyPath } from "@/lib/ssh/keys";
import { getServerRouteContext, rethrowConstraint } from "@/lib/servers/api";
import { toServerDto } from "@/lib/servers/serialize";
import { serverIdSchema, serverPatchSchema } from "@/lib/validation/server";

function requireServerRow(db: ReturnType<typeof getServerRouteContext>["db"], id: string) {
  const server = getServer(db, id);

  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${id} not found`);
  }

  return server;
}

export const GET = apiHandler({ params: serverIdSchema }, async ({ params }) => {
  const { db } = getServerRouteContext();

  return jsonOk({ server: toServerDto(requireServerRow(db, params.id)) });
});

export const PATCH = apiHandler(
  {
    params: serverIdSchema,
    body: serverPatchSchema,
    rateLimit: mutationRateLimiter,
  },
  async ({ params, body }) => {
    const { db, keysDir } = getServerRouteContext();
    const existing = requireServerRow(db, params.id);

    if (body.keyFile !== undefined) {
      resolveKeyPath(keysDir, body.keyFile);
    }

    const identityChanged =
      (body.host !== undefined && body.host !== existing.host) ||
      (body.port !== undefined && body.port !== existing.port);

    try {
      const server = updateServer(db, params.id, {
        ...body,
        ...(identityChanged
          ? {
              hostKeyFingerprint: null,
              // A stale mismatch/offline message described the old identity.
              status: "unknown",
              lastSeenAt: null,
              lastError: null,
            }
          : {}),
      });

      return jsonOk({ server: toServerDto(server) });
    } catch (error) {
      return rethrowConstraint(error);
    }
  },
);

export const DELETE = apiHandler(
  { params: serverIdSchema, rateLimit: mutationRateLimiter },
  async ({ params }) => {
    const { db } = getServerRouteContext();

    if (!deleteServer(db, params.id)) {
      throw new UpdaterError("NOT_FOUND", `Server ${params.id} not found`);
    }

    return jsonOk({ ok: true });
  },
);

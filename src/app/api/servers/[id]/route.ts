import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { mutationRateLimiter } from "@/lib/auth/rate-limit";
import {
  deleteServer,
  getServer,
  updateServer,
  type UpdateServerInput,
} from "@/lib/db/repositories/servers";
import { UpdaterError } from "@/lib/errors";
import { resolveKeyPath } from "@/lib/ssh/keys";
import { withKeyLock } from "@/lib/ssh/key-lock";
import { encryptPassword } from "@/lib/ssh/password-crypto";
import { resolveServerPassword } from "@/lib/ssh/server-password";
import {
  getServerRouteContext,
  requireConfirmedFingerprint,
  rethrowConstraint,
  verifyServerConnection,
} from "@/lib/servers/api";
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
    const { db, keysDir, keyPassphrase, keyEncryptionSecret } = getServerRouteContext();
    const existing = requireServerRow(db, params.id);
    const { password, ...editable } = body;

    const authMethod =
      body.authMethod ??
      (password !== undefined && password.length > 0
        ? "password"
        : body.keyFile !== undefined
          ? "key"
          : existing.authMethod === "password"
            ? "password"
            : "key");

    const suppliedPassword = password !== undefined && password.length > 0;
    const keepsStoredPassword =
      authMethod === "password" &&
      !suppliedPassword &&
      existing.authMethod === "password" &&
      existing.passwordEncrypted !== null;

    if (authMethod === "password" && !suppliedPassword && !keepsStoredPassword) {
      throw new UpdaterError(
        "VALIDATION_ERROR",
        "A password is required when enabling password authentication",
      );
    }

    const keyFile =
      authMethod === "key"
        ? (body.keyFile ?? (existing.authMethod === "key" ? existing.keyFile : null))
        : null;

    if (authMethod === "key" && (keyFile === null || keyFile.length === 0)) {
      throw new UpdaterError(
        "VALIDATION_ERROR",
        "A key file is required when enabling key authentication",
      );
    }

    const authMethodChanged = authMethod !== existing.authMethod;
    const keyChanged = authMethod === "key" && keyFile !== existing.keyFile;
    const passwordChanged = authMethod === "password" && suppliedPassword;
    const credentialsChanged = authMethodChanged || keyChanged || passwordChanged;
    const identityChanged =
      (body.host !== undefined && body.host !== existing.host) ||
      (body.port !== undefined && body.port !== existing.port);

    // A credential cannot be verified against an identity that has not been
    // probed and confirmed yet. Rejecting the combined edit prevents the old
    // PATCH-then-confirm flow from persisting an unauthenticated credential.
    if (identityChanged && credentialsChanged) {
      throw new UpdaterError(
        "VALIDATION_ERROR",
        "Change and confirm the host or port first, then update credentials in a separate edit",
      );
    }

    const update = (): ReturnType<typeof updateServer> => {
      const values: UpdateServerInput = {
        ...editable,
        authMethod,
        keyFile: authMethod === "key" ? keyFile : null,
        passwordEncrypted:
          authMethod === "password"
            ? suppliedPassword
              ? encryptPassword(existing.id, password as string, keyEncryptionSecret)
              : existing.passwordEncrypted
            : null,
        ...(identityChanged
          ? {
              hostKeyFingerprint: null,
              // A stale mismatch/offline message described the old identity.
              status: "unknown",
              lastSeenAt: null,
              lastError: null,
            }
          : {}),
      };

      try {
        return updateServer(db, params.id, values);
      } catch (error) {
        return rethrowConstraint(error);
      }
    };

    const verifyAndPersist = async (): Promise<ReturnType<typeof updateServer>> => {
      if (keyFile !== null) {
        resolveKeyPath(keysDir, keyFile);
      }

      // Credentials are exercised against the current confirmed host key before
      // any column changes. Identity changes were rejected above when paired
      // with a credential change.
      if (credentialsChanged) {
        const fingerprint = requireConfirmedFingerprint(existing);
        const connectionPassword =
          authMethod === "password"
            ? suppliedPassword
              ? (password as string)
              : resolveServerPassword(existing, keyEncryptionSecret)
            : undefined;

        await verifyServerConnection(
          {
            host: body.host ?? existing.host,
            port: body.port ?? existing.port,
            username: body.username ?? existing.username,
            authMethod,
            ...(authMethod === "key"
              ? { keyFile: keyFile as string }
              : { password: connectionPassword as string }),
            hostKeyFingerprint: fingerprint,
          },
          keysDir,
          keyPassphrase,
        );
      }

      return update();
    };

    const server =
      keyFile === null ? await verifyAndPersist() : await withKeyLock(keyFile, verifyAndPersist);

    return jsonOk({ server: toServerDto(server) });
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

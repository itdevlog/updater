import type { NextResponse } from "next/server";

import {
  jsonError,
  jsonOk,
  jsonValidationError,
  readJsonBody,
  toErrorResponse,
} from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import {
  deleteServer,
  getServer,
  listServers,
  setServerFingerprint,
  updateServer,
} from "@/lib/db/repositories/servers";
import { serverPatchSchema } from "@/lib/validation/server";

export const runtime = "nodejs";

export interface ServerRouteContext {
  params: Promise<{ id: string }>;
}

async function serverId(context: ServerRouteContext): Promise<string> {
  const params = await context.params;
  return params.id;
}

function notFound(): NextResponse {
  return jsonError("NOT_FOUND", "Server not found", 404);
}

export async function GET(_request: Request, context: ServerRouteContext): Promise<NextResponse> {
  try {
    const server = getServer(getDb(), await serverId(context));
    if (server === undefined) {
      return notFound();
    }

    return jsonOk({ server });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: ServerRouteContext): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const id = await serverId(context);
    const db = getDb();
    const current = getServer(db, id);
    if (current === undefined) {
      return notFound();
    }

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = serverPatchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const patch = parsed.data;
    const nextHost = patch.host ?? current.host;
    const nextPort = patch.port ?? current.port;
    const nextUsername = patch.username ?? current.username;

    const conflict = listServers(db).find(
      (server) =>
        server.id !== id &&
        server.host === nextHost &&
        server.port === nextPort &&
        server.username === nextUsername,
    );
    if (conflict !== undefined) {
      return jsonError(
        "VALIDATION_ERROR",
        "A server with the same host, port and username already exists",
        409,
      );
    }

    const connectionChanged = nextHost !== current.host || nextPort !== current.port;
    const updated = updateServer(db, id, patch);
    if (updated === undefined) {
      return notFound();
    }

    if (connectionChanged) {
      // The host key belongs to the previous host/port pair. Keep the new
      // connection unusable until the administrator confirms a fresh probe.
      const server = setServerFingerprint(db, id, null) ?? updated;
      return jsonOk({ server, requiresFingerprint: true });
    }

    return jsonOk({ server: updated, requiresFingerprint: false });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(request: Request, context: ServerRouteContext): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const id = await serverId(context);
    const db = getDb();
    if (getServer(db, id) === undefined) {
      return notFound();
    }

    const deleted = deleteServer(db, id);
    if (!deleted) {
      return notFound();
    }

    return jsonOk({ deleted: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}

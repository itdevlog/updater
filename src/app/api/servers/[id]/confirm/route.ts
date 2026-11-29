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
import { getServer, setServerFingerprint } from "@/lib/db/repositories/servers";
import { serverConfirmSchema } from "@/lib/validation/server";

export const runtime = "nodejs";

export interface ServerConfirmRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Persists the host key fingerprint that the administrator confirmed after a
 * probe. Confirmation is explicit: no API path saves an unconfirmed key.
 */
export async function POST(
  request: Request,
  context: ServerConfirmRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    if (getServer(db, id) === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = serverConfirmSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const server = setServerFingerprint(db, id, parsed.data.hostKeyFingerprint);
    if (server === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    return jsonOk({ server });
  } catch (error) {
    return toErrorResponse(error);
  }
}

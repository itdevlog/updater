import type { NextResponse } from "next/server";

import {
  jsonError,
  jsonOk,
  jsonValidationError,
  readJsonBody,
  toErrorResponse,
} from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { loadEnv } from "@/lib/config/env";
import { probeServer } from "@/lib/ssh/connection";
import { serverProbeSchema } from "@/lib/validation/server";

export const runtime = "nodejs";

/**
 * Checks SSH connectivity for a server that has not been saved yet and
 * returns the presented host key fingerprint. Nothing is written to the
 * database: the fingerprint must be confirmed through `POST /api/servers`.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = serverProbeSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const env = loadEnv();
    const probe = await probeServer(parsed.data, { keysDir: env.keysDir });

    return jsonOk({ fingerprint: probe.fingerprint });
  } catch (error) {
    return toErrorResponse(error);
  }
}

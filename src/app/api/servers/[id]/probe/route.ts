import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { loadEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db";
import { getServer } from "@/lib/db/repositories/servers";
import { probeServer } from "@/lib/ssh/connection";

export const runtime = "nodejs";

export interface ServerProbeRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Re-probes a saved server with its stored connection settings. The returned
 * fingerprint is only a proposal; `POST /api/servers/[id]/confirm` persists it.
 */
export async function POST(
  request: Request,
  context: ServerProbeRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const server = getServer(getDb(), id);
    if (server === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    const env = loadEnv();
    const probe = await probeServer(
      {
        host: server.host,
        port: server.port,
        username: server.username,
        keyFile: server.keyFile,
      },
      { keysDir: env.keysDir },
    );

    return jsonOk({ fingerprint: probe.fingerprint });
  } catch (error) {
    return toErrorResponse(error);
  }
}

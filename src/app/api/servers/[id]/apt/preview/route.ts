import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { previewApt } from "@/lib/apt";
import { getDb } from "@/lib/db";
import { getServer } from "@/lib/db/repositories/servers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServerAptPreviewRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Returns the command sequence an apt apply performs. Preview is read-only.
 * The post-apply check repeats the sudo probe, so it is shown once here rather
 * than as a literal duplicate. Root is inferred from the configured SSH
 * username because privilege detection requires a live connection.
 */
export async function GET(
  _request: Request,
  context: ServerAptPreviewRouteContext,
): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const server = getServer(getDb(), id);
    if (server === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    return jsonOk({
      preview: previewApt({ isRoot: server.username.trim().toLowerCase() === "root" }),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

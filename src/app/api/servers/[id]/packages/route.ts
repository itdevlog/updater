import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { listPackageUpdates } from "@/lib/db/repositories/packages";
import { getServer } from "@/lib/db/repositories/servers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServerPackagesRouteContext {
  params: Promise<{ id: string }>;
}

/** Returns the latest stored apt update snapshot for one server. */
export async function GET(
  _request: Request,
  context: ServerPackagesRouteContext,
): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const db = getDb();
    if (getServer(db, id) === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    return jsonOk({ packages: listPackageUpdates(db, id) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

import type { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { getServer } from "@/lib/db/repositories/servers";
import { listServicesByServer } from "@/lib/db/repositories/services";
import type { ServiceState } from "@/lib/domain/types";
import { isServiceState } from "@/lib/domain/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServerServicesRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Reads `?state=` filters. Repeated parameters and comma-separated values are
 * both accepted, which keeps the API convenient for links and bulk requests.
 * Returns null for an unknown state.
 */
function readStates(request: Request): ServiceState[] | null {
  const values = new URL(request.url).searchParams
    .getAll("state")
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter((value) => value !== "");

  if (values.length === 0) {
    return [];
  }

  const states: ServiceState[] = [];
  for (const value of values) {
    if (!isServiceState(value)) {
      return null;
    }
    if (!states.includes(value)) {
      states.push(value);
    }
  }

  return states;
}

/** Lists services for one server, optionally filtered to one or more states. */
export async function GET(
  request: Request,
  context: ServerServicesRouteContext,
): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const db = getDb();
    if (getServer(db, id) === undefined) {
      return jsonError("NOT_FOUND", "Server not found", 404);
    }

    const states = readStates(request);
    if (states === null) {
      return jsonError("VALIDATION_ERROR", "Unknown service state", 400);
    }

    const services = listServicesByServer(
      db,
      id,
      states.length === 0 ? {} : { state: states.length === 1 ? states[0] : states },
    );

    return jsonOk({ services });
  } catch (error) {
    return toErrorResponse(error);
  }
}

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
import { createServer, listServers } from "@/lib/db/repositories/servers";
import { serverInputSchema } from "@/lib/validation/server";

export const runtime = "nodejs";

function queryOf(request: Request): URLSearchParams {
  try {
    return new URL(request.url, "http://localhost").searchParams;
  } catch {
    return new URLSearchParams();
  }
}

export async function GET(request?: Request): Promise<NextResponse> {
  try {
    const params = request === undefined ? new URLSearchParams() : queryOf(request);
    const query = params.get("q")?.trim().toLowerCase() ?? "";
    const tag = params.get("tag")?.trim() ?? "";

    let servers = listServers(getDb());

    if (query !== "") {
      servers = servers.filter(
        (server) =>
          server.name.toLowerCase().includes(query) || server.host.toLowerCase().includes(query),
      );
    }
    if (tag !== "") {
      servers = servers.filter((server) => server.tags.includes(tag));
    }

    return jsonOk({ servers });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = serverInputSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const db = getDb();
    const duplicate = listServers(db).find(
      (server) =>
        server.host === parsed.data.host &&
        server.port === parsed.data.port &&
        server.username === parsed.data.username,
    );
    if (duplicate !== undefined) {
      return jsonError(
        "VALIDATION_ERROR",
        "A server with the same host, port and username already exists",
        409,
      );
    }

    const server = createServer(db, parsed.data);

    return jsonOk({ server }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

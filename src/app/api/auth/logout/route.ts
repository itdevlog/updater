import { NextResponse } from "next/server";

import { jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { loadEnv } from "@/lib/config/env";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const env = loadEnv();
    const response = jsonOk({ ok: true });
    response.cookies.set(SESSION_COOKIE, "", {
      ...sessionCookieOptions(env.cookieSecure),
      maxAge: 0,
    });
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}

import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { getClientIp, assertSameOrigin } from "@/lib/auth/origin";
import { verifyPassword } from "@/lib/auth/password";
import { loginRateLimiter } from "@/lib/auth/rate-limit";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session";
import { loadEnv } from "@/lib/config/env";
import { UpdaterError } from "@/lib/errors";

export const dynamic = "force-dynamic";

const loginBody = z.object({
  password: z.string().min(1).max(4096),
});

/**
 * Public login endpoint. It is intentionally outside apiHandler because it
 * cannot require an existing session, but still applies Origin checking,
 * validation, bounded rate limiting and the shared error mapper.
 */
export async function POST(request: NextRequest): Promise<Response> {
  try {
    const env = loadEnv();
    assertSameOrigin(request, env.trustProxy);

    const ip = getClientIp(request, env.trustProxy);
    // Reserve the attempt synchronously, before the first await, so concurrent
    // guesses cannot all pass the check before a failure is recorded.
    if (!loginRateLimiter.consume(ip)) {
      return jsonError("RATE_LIMITED", "Too many login attempts", 429);
    }

    const parsed = loginBody.safeParse(await readJson(request));
    if (!parsed.success) {
      // Validation failures intentionally keep the reserved slot; malformed
      // requests still cost an attempt and are never counted twice.
      throw new UpdaterError("VALIDATION_ERROR", "Invalid request body");
    }

    if (!verifyPassword(parsed.data.password, env.adminPassword)) {
      return jsonError("UNAUTHORIZED", "Invalid password", 401);
    }

    loginRateLimiter.reset(ip);
    const token = await createSessionToken(env.sessionSecret);
    const response = jsonOk({ ok: true });
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(env.cookieSecure));
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}

async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new UpdaterError("VALIDATION_ERROR", "Invalid JSON body");
  }
}

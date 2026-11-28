import { NextResponse } from "next/server";

import { jsonError, jsonOk, toErrorResponse } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { loginRateLimiter } from "@/lib/auth/rate-limit";
import { verifyPassword } from "@/lib/auth/password";
import { SESSION_COOKIE, createSessionToken, sessionCookieOptions } from "@/lib/auth/session";
import { loadEnv } from "@/lib/config/env";

export const runtime = "nodejs";

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first === undefined || first === "" ? "local" : first;
}

function rateLimited(): NextResponse {
  return jsonError("RATE_LIMITED", "Too many failed login attempts. Try again later.", 429);
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const env = loadEnv();
    const ip = clientIp(request);

    if (loginRateLimiter.isBlocked(ip)) {
      return rateLimited();
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const password =
      typeof body === "object" && body !== null && "password" in body
        ? (body as { password?: unknown }).password
        : undefined;

    if (typeof password !== "string") {
      return jsonError("VALIDATION_ERROR", "Password is required", 400);
    }

    // The early check above ran before `await request.json()`. Re-check now,
    // with no await between this check, verifyPassword and recordFailure, so
    // concurrent attempts cannot all pass the check before any failure is
    // recorded.
    if (loginRateLimiter.isBlocked(ip)) {
      return rateLimited();
    }

    if (!verifyPassword(password, env.adminPassword)) {
      loginRateLimiter.recordFailure(ip);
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

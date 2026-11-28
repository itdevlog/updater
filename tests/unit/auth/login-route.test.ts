import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { POST } from "@/app/api/auth/login/route";
import { loginRateLimiter } from "@/lib/auth/rate-limit";

const IP = "203.0.113.10";
const ORIGIN = "http://updater.local";

const originalEnv = {
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  SESSION_SECRET: process.env.SESSION_SECRET,
  COOKIE_SECURE: process.env.COOKIE_SECURE,
};

function restoreEnv(key: keyof typeof originalEnv, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function loginRequest(password: string): Request {
  return new Request(`${ORIGIN}/api/auth/login`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      host: "updater.local",
      "content-type": "application/json",
      "x-forwarded-for": IP,
    },
    body: JSON.stringify({ password }),
  });
}

beforeEach(() => {
  process.env.ADMIN_PASSWORD = "123456789012";
  process.env.SESSION_SECRET = "s".repeat(32);
  process.env.COOKIE_SECURE = "false";
  loginRateLimiter.reset(IP);
});

afterAll(() => {
  restoreEnv("ADMIN_PASSWORD", originalEnv.ADMIN_PASSWORD);
  restoreEnv("SESSION_SECRET", originalEnv.SESSION_SECRET);
  restoreEnv("COOKIE_SECURE", originalEnv.COOKIE_SECURE);
});

describe("POST /api/auth/login rate limiting", () => {
  it("admits no more than five concurrent wrong-password failures in a window", async () => {
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => POST(loginRequest("wrong-password"))),
    );
    const statuses = responses.map((response) => response.status);

    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
    expect(loginRateLimiter.isBlocked(IP)).toBe(true);
  });
});

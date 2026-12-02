import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { loginRateLimiter } from "@/lib/auth/rate-limit";
import {
  createSessionToken,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  verifySessionToken,
} from "@/lib/auth/session";

const ADMIN_PASSWORD = "admin-password-123";
const SECRET = "s".repeat(32);
const LOGIN_URL = "http://updater.local/api/auth/login";
const LOGOUT_URL = "http://updater.local/api/auth/logout";

beforeEach(() => {
  process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
  process.env.SESSION_SECRET = SECRET;
  process.env.TRUST_PROXY = "false";
  process.env.COOKIE_SECURE = "false";
  for (const ip of ["local", "203.0.113.8", "203.0.113.9", "198.51.100.7"]) {
    loginRateLimiter.reset(ip);
  }
});

function loginRequest(
  body: unknown,
  options: { origin?: string | null; headers?: Record<string, string>; rawBody?: string } = {},
): NextRequest {
  const headers = new Headers({
    "content-type": "application/json",
    ...(options.headers ?? {}),
  });
  const origin =
    options.origin === undefined ? LOGIN_URL.replace("/api/auth/login", "") : options.origin;
  if (origin !== null) {
    headers.set("origin", origin);
  }

  return new NextRequest(LOGIN_URL, {
    method: "POST",
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
}

function logoutRequest(options: { cookie?: string; origin?: string | null } = {}): NextRequest {
  const headers = new Headers();
  const origin = options.origin === undefined ? "http://updater.local" : options.origin;
  if (origin !== null) {
    headers.set("origin", origin);
  }
  if (options.cookie !== undefined) {
    headers.set("cookie", options.cookie);
  }

  return new NextRequest(LOGOUT_URL, { method: "POST", headers });
}

function sessionTokenFrom(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  expect(setCookie).not.toBeNull();
  const match = /updater_session=([^;]+)/.exec(setCookie!);
  expect(match).not.toBeNull();
  return match![1]!;
}

describe("POST /api/auth/login", () => {
  it("sets an HttpOnly, SameSite=Lax session cookie on success", async () => {
    const response = await login(loginRequest({ password: ADMIN_PASSWORD }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe("no-store");

    const setCookie = response.headers.get("set-cookie")!;
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(setCookie).not.toContain("Secure");

    expect(await verifySessionToken(sessionTokenFrom(response), SECRET)).toBe(true);
  });

  it("adds Secure when COOKIE_SECURE is true", async () => {
    process.env.COOKIE_SECURE = "true";

    const response = await login(loginRequest({ password: ADMIN_PASSWORD }));

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("Secure");
  });

  it("rejects a wrong password with 401, no cookie, and no secret leakage", async () => {
    const response = await login(loginRequest({ password: "wrong password" }));
    const raw = await response.text();

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(JSON.parse(raw)).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect(raw).not.toContain(ADMIN_PASSWORD);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain("wrong password");
  });

  it("returns 429 after five failures and refuses a correct password while blocked", async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await login(loginRequest({ password: `wrong-${attempt}` }));
      expect(response.status).toBe(401);
      expect(response.headers.get("set-cookie")).toBeNull();
    }

    const blocked = await login(loginRequest({ password: ADMIN_PASSWORD }));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("set-cookie")).toBeNull();
    expect(await blocked.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
  });

  it("reserves an attempt before awaiting the body so a concurrent burst cannot bypass the limit", async () => {
    const releases: Array<() => void> = [];
    const requests = Array.from({ length: 6 }, () => {
      const request = loginRequest({ password: "wrong" });
      let release!: () => void;
      const bodyReady = new Promise<void>((resolve) => {
        release = resolve;
      });

      vi.spyOn(request, "json").mockImplementation(async () => {
        await bodyReady;
        return { password: "wrong" };
      });

      releases.push(release);
      return request;
    });

    // Calling the handlers starts them synchronously up to their first await;
    // every request must have passed the pre-body check before any body is
    // allowed to resolve.
    const pending = requests.map((request) => login(request));
    expect(releases).toHaveLength(6);
    for (const release of releases) {
      release();
    }

    const statuses = (await Promise.all(pending)).map((response) => response.status);

    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
  });

  it("ignores spoofed X-Forwarded-For values when the proxy is not trusted", async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await login(
        loginRequest(
          { password: "wrong" },
          { headers: { "x-forwarded-for": `198.51.100.${attempt}, 203.0.113.8` } },
        ),
      );
      expect(response.status).toBe(401);
    }

    const blocked = await login(
      loginRequest({ password: ADMIN_PASSWORD }, { headers: { "x-forwarded-for": "203.0.113.9" } }),
    );
    expect(blocked.status).toBe(429);
  });

  it("uses the last valid X-Forwarded-For address when TRUST_PROXY is true", async () => {
    process.env.TRUST_PROXY = "true";

    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await login(
        loginRequest(
          { password: "wrong" },
          { headers: { "x-forwarded-for": `spoofed-${attempt}, 203.0.113.8` } },
        ),
      );
      expect(response.status).toBe(401);
    }

    const sameAddress = await login(
      loginRequest(
        { password: ADMIN_PASSWORD },
        { headers: { "x-forwarded-for": "spoofed, 203.0.113.8" } },
      ),
    );
    expect(sameAddress.status).toBe(429);

    const otherAddress = await login(
      loginRequest(
        { password: ADMIN_PASSWORD },
        { headers: { "x-forwarded-for": "spoofed, 203.0.113.9" } },
      ),
    );
    expect(otherAddress.status).toBe(200);
    expect(otherAddress.headers.get("set-cookie")).not.toBeNull();
  });

  it("rejects a missing or cross-origin Origin without consuming a login attempt", async () => {
    for (const origin of [null, "http://evil.local"]) {
      const response = await login(loginRequest({ password: "wrong" }, { origin }));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
    }

    const success = await login(loginRequest({ password: ADMIN_PASSWORD }));
    expect(success.status).toBe(200);
  });

  it("rejects malformed JSON and a missing password as validation errors", async () => {
    const malformed = await login(loginRequest(null, { rawBody: "{" }));
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });

    const missing = await login(loginRequest({}));
    expect(missing.status).toBe(400);
  });

  it("does not include the issued token in the JSON body", async () => {
    const response = await login(loginRequest({ password: ADMIN_PASSWORD }));
    const token = sessionTokenFrom(response);
    const raw = await response.clone().text();

    expect(raw).not.toContain(token);
  });
});

describe("POST /api/auth/logout", () => {
  it("clears the session cookie for an authenticated same-origin request", async () => {
    const token = await createSessionToken(SECRET);
    const response = await logout(logoutRequest({ cookie: `${SESSION_COOKIE}=${token}` }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const setCookie = response.headers.get("set-cookie")!;
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain("Max-Age=0");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain(token);
  });

  it("requires a session", async () => {
    const response = await logout(logoutRequest());

    expect(response.status).toBe(401);
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "UNAUTHORIZED" },
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects a cross-origin logout even with a valid session", async () => {
    const token = await createSessionToken(SECRET);
    const response = await logout(
      logoutRequest({ cookie: `${SESSION_COOKIE}=${token}`, origin: "http://evil.local" }),
    );

    expect(response.status).toBe(403);
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "CSRF_REJECTED" },
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { config, proxy } from "@/proxy";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";

const SECRET = "s".repeat(32);
let token: string;

beforeEach(async () => {
  process.env.ADMIN_PASSWORD = "admin-password-123";
  process.env.SESSION_SECRET = SECRET;
  process.env.TRUST_PROXY = "false";
  token = await createSessionToken(SECRET);
});

function request(path: string, options: { cookie?: string; method?: string } = {}): NextRequest {
  const headers = new Headers();
  if (options.cookie !== undefined) {
    headers.set("cookie", options.cookie);
  }
  return new NextRequest(`http://updater.local${path}`, {
    method: options.method ?? "GET",
    headers,
  });
}

function isAllowed(response: Response): boolean {
  return response.status === 200 && response.headers.get("location") === null;
}

describe("proxy", () => {
  it("uses the exact Next.js matcher and never intercepts static assets", () => {
    expect(config.matcher).toEqual(["/((?!_next/static|_next/image|favicon.ico).*)"]);
  });

  it("allows the public login page and API endpoints without a session", async () => {
    expect(isAllowed(await proxy(request("/login")))).toBe(true);
    expect(isAllowed(await proxy(request("/api/health")))).toBe(true);
    expect(isAllowed(await proxy(request("/api/auth/login", { method: "POST" })))).toBe(true);
  });

  it("returns a JSON 401 for protected APIs without a session", async () => {
    const response = await proxy(request("/api/servers"));

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
    const raw = await response.text();
    expect(JSON.parse(raw)).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(token);
  });

  it("treats logout as protected", async () => {
    const response = await proxy(request("/api/auth/logout", { method: "POST" }));
    expect(response.status).toBe(401);
  });

  it("redirects protected pages to login with the original path and query", async () => {
    const response = await proxy(request("/servers?page=2"));

    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/servers?page=2");
  });

  it("allows protected pages and APIs with a valid session", async () => {
    const cookie = `${SESSION_COOKIE}=${token}`;

    expect(isAllowed(await proxy(request("/servers", { cookie })))).toBe(true);
    expect(isAllowed(await proxy(request("/api/servers", { cookie })))).toBe(true);
  });

  it("rejects a token signed with another secret", async () => {
    const cookie = `${SESSION_COOKIE}=${await createSessionToken("x".repeat(32))}`;

    expect((await proxy(request("/api/servers", { cookie }))).status).toBe(401);
    expect((await proxy(request("/servers", { cookie }))).status).toBe(307);
  });

  it("rejects malformed cookies and missing configuration without leaking details", async () => {
    const malformed = await proxy(request("/api/servers", { cookie: `${SESSION_COOKIE}=bad` }));
    expect(malformed.status).toBe(401);

    delete process.env.SESSION_SECRET;
    const unconfigured = await proxy(
      request("/api/servers", { cookie: `${SESSION_COOKIE}=${token}` }),
    );
    const raw = await unconfigured.text();
    expect(unconfigured.status).toBe(401);
    expect(raw).not.toContain("SESSION_SECRET");
  });
});

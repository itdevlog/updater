import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiHandler } from "@/lib/api/handler";
import { jsonOk } from "@/lib/api/response";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { LoginRateLimiter } from "@/lib/auth/rate-limit";
import { UpdaterError } from "@/lib/errors";

const SECRET = "s".repeat(32);
const ADMIN_PASSWORD = "admin-password-123";
let token: string;

beforeEach(async () => {
  process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
  process.env.SESSION_SECRET = SECRET;
  process.env.TRUST_PROXY = "false";
  process.env.COOKIE_SECURE = "false";
  token = await createSessionToken(SECRET);
});

function authenticatedRequest(
  url: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
): NextRequest {
  const headers = new Headers(init.headers);
  headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  return new NextRequest(url, { ...init, headers });
}

function mutatingRequest(url: string, origin: string | null = "http://updater.local"): NextRequest {
  const headers = new Headers({ cookie: `${SESSION_COOKIE}=${token}` });
  if (origin !== null) {
    headers.set("origin", origin);
  }
  return new NextRequest(url, { method: "POST", headers });
}

describe("apiHandler", () => {
  it("rejects a request without a session before invoking the handler", async () => {
    const handler = vi.fn(async () => jsonOk({ ok: true }));
    const guarded = apiHandler({}, handler);

    const response = await guarded(new NextRequest("http://updater.local/api/test"));

    expect(response.status).toBe(401);
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "UNAUTHORIZED" },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("rejects an invalid session token", async () => {
    const handler = vi.fn(async () => jsonOk({ ok: true }));
    const guarded = apiHandler({}, handler);
    const request = new NextRequest("http://updater.local/api/test", {
      headers: { cookie: `${SESSION_COOKIE}=${token}x` },
    });

    expect((await guarded(request)).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("enforces a same-origin Origin check for mutations", async () => {
    const handler = vi.fn(async () => jsonOk({ ok: true }));
    const guarded = apiHandler({}, handler);

    for (const origin of [null, "http://evil.local"]) {
      const response = await guarded(mutatingRequest("http://updater.local/api/test", origin));
      expect(response.status).toBe(403);
      expect((await response.json()) as { error: { code: string } }).toMatchObject({
        error: { code: "CSRF_REJECTED" },
      });
    }
    expect(handler).not.toHaveBeenCalled();

    const accepted = await guarded(mutatingRequest("http://updater.local/api/test"));
    expect(accepted.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("can require Origin for an explicitly declared mutation even on GET", async () => {
    const guarded = apiHandler({ mutation: true }, async () => jsonOk({ ok: true }));
    const response = await guarded(authenticatedRequest("http://updater.local/api/test"));

    expect(response.status).toBe(403);
  });

  it("parses query, params and a zod body", async () => {
    const guarded = apiHandler(
      {
        query: z.object({ page: z.coerce.number().int().positive() }),
        params: z.object({ id: z.string().min(1) }),
        body: z.object({ name: z.string().min(2) }),
      },
      async ({ body, query, params, ip }) => jsonOk({ body, query, params, ip }),
    );

    const request = authenticatedRequest("http://updater.local/api/items/abc?page=2", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://updater.local" },
      body: JSON.stringify({ name: "demo" }),
    });
    const response = await guarded(request, { params: Promise.resolve({ id: "abc" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      body: { name: "demo" },
      query: { page: 2 },
      params: { id: "abc" },
      ip: "local",
    });
  });

  it("maps invalid JSON, query and body input to 400", async () => {
    const guarded = apiHandler(
      { query: z.object({ page: z.coerce.number() }), body: z.object({ name: z.string() }) },
      async () => jsonOk({ ok: true }),
    );

    for (const body of ["{", JSON.stringify({ name: 123 })]) {
      const response = await guarded(
        authenticatedRequest("http://updater.local/api/test?page=one", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://updater.local" },
          body,
        }),
      );
      expect(response.status).toBe(400);
      expect((await response.json()) as { error: { code: string } }).toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      });
    }

    const validBodyInvalidQuery = await guarded(
      authenticatedRequest("http://updater.local/api/test?page=one", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://updater.local" },
        body: JSON.stringify({ name: "demo" }),
      }),
    );
    expect(validBodyInvalidQuery.status).toBe(400);
  });

  it("rejects a request body above the configured byte limit before parsing", async () => {
    const handler = vi.fn(async () => jsonOk({ ok: true }));
    const guarded = apiHandler(
      { body: z.object({ value: z.string() }), maxBodyBytes: 64 },
      handler,
    );
    const response = await guarded(
      authenticatedRequest("http://updater.local/api/test", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://updater.local" },
        body: JSON.stringify({ value: "a".repeat(128) }),
      }),
    );

    expect(response.status).toBe(400);
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("enforces maxBodyBytes at the exact UTF-8 byte boundary", async () => {
    const body = JSON.stringify({ value: "a".repeat(32) });
    const limit = Buffer.byteLength(body);
    const handler = vi.fn(async () => jsonOk({ ok: true }));

    const accepted = apiHandler(
      { body: z.object({ value: z.string() }), maxBodyBytes: limit },
      handler,
    );
    const acceptedResponse = await accepted(
      authenticatedRequest("http://updater.local/api/test", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://updater.local" },
        body,
      }),
    );

    expect(acceptedResponse.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();

    const rejectedHandler = vi.fn(async () => jsonOk({ ok: true }));
    const rejected = apiHandler(
      { body: z.object({ value: z.string() }), maxBodyBytes: limit - 1 },
      rejectedHandler,
    );
    const rejectedResponse = await rejected(
      authenticatedRequest("http://updater.local/api/test", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://updater.local" },
        body,
      }),
    );

    expect(rejectedResponse.status).toBe(400);
    expect(await rejectedResponse.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR", message: "Request body is too large" },
    });
    expect(rejectedHandler).not.toHaveBeenCalled();
  });

  it("enforces a supplied rate limiter", async () => {
    let now = 1_000;
    const limiter = new LoginRateLimiter(1, 60_000, () => now);
    const handler = vi.fn(async () => jsonOk({ ok: true }));
    const guarded = apiHandler({ rateLimit: limiter }, handler);
    const request = () => authenticatedRequest("http://updater.local/api/test");

    expect((await guarded(request())).status).toBe(200);
    const blocked = await guarded(request());
    expect(blocked.status).toBe(429);
    expect((await blocked.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "RATE_LIMITED" },
    });
    expect(handler).toHaveBeenCalledOnce();

    now += 60_000;
    expect((await guarded(request())).status).toBe(200);
  });

  it("maps typed errors and hides unexpected internal errors", async () => {
    const notFound = apiHandler({}, async () => {
      throw new UpdaterError("NOT_FOUND", "The item does not exist");
    });
    const response = await notFound(authenticatedRequest("http://updater.local/api/test"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "NOT_FOUND", message: "The item does not exist" },
    });

    const internal = apiHandler({}, async () => {
      throw new Error("database password is hunter2");
    });
    const internalResponse = await internal(authenticatedRequest("http://updater.local/api/test"));
    const raw = await internalResponse.text();
    expect(internalResponse.status).toBe(500);
    expect(raw).not.toContain("hunter2");
    expect(JSON.parse(raw)).toEqual({
      error: { code: "INTERNAL", message: "Internal server error" },
    });
  });

  it("marks API responses as non-cacheable", async () => {
    const guarded = apiHandler({}, async () => jsonOk({ ok: true }));
    const response = await guarded(authenticatedRequest("http://updater.local/api/test"));

    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

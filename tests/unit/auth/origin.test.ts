import { describe, expect, it } from "vitest";

import { assertSameOrigin } from "@/lib/auth/origin";

function request(method: string, headers: Record<string, string> = {}): Request {
  return new Request("http://updater.local/api/x", { method, headers });
}

describe("assertSameOrigin", () => {
  it("rejects a mutating request from another origin", () => {
    expect(() =>
      assertSameOrigin(request("POST", { origin: "http://evil.local", host: "updater.local" })),
    ).toThrow(/CSRF/);
  });

  it("rejects a mutating request without an origin header", () => {
    expect(() => assertSameOrigin(request("POST", { host: "updater.local" }))).toThrow(/CSRF/);
  });

  it("rejects an invalid origin header", () => {
    expect(() =>
      assertSameOrigin(request("POST", { origin: "not a url", host: "updater.local" })),
    ).toThrow(/CSRF/);
  });

  it("rejects a mutating request without a host header", () => {
    expect(() => assertSameOrigin(request("POST", { origin: "http://updater.local" }))).toThrow(
      /CSRF/,
    );
  });

  it("accepts matching host and port", () => {
    expect(() =>
      assertSameOrigin(
        request("POST", { origin: "http://updater.local:3000", host: "updater.local:3000" }),
      ),
    ).not.toThrow();
  });

  it("rejects a mismatched port", () => {
    expect(() =>
      assertSameOrigin(
        request("POST", { origin: "http://updater.local:3001", host: "updater.local:3000" }),
      ),
    ).toThrow(/CSRF/);
  });

  it("compares hosts, so a different scheme with the same host is allowed", () => {
    expect(() =>
      assertSameOrigin(request("POST", { origin: "https://updater.local", host: "updater.local" })),
    ).not.toThrow();
  });

  it("ignores safe methods", () => {
    expect(() => assertSameOrigin(request("GET"))).not.toThrow();
    expect(() => assertSameOrigin(request("HEAD"))).not.toThrow();
  });

  it("guards every mutating method", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(() =>
        assertSameOrigin(request(method, { origin: "http://evil.local", host: "updater.local" })),
      ).toThrow(/CSRF/);
    }
  });
});

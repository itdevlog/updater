import { afterEach, describe, expect, it } from "vitest";
import { assertSameOrigin, getClientIp } from "@/lib/auth/origin";

const ORIGINAL_TRUST_PROXY = process.env.TRUST_PROXY;

function restoreTrustProxy(): void {
  if (ORIGINAL_TRUST_PROXY === undefined) {
    delete process.env.TRUST_PROXY;
  } else {
    process.env.TRUST_PROXY = ORIGINAL_TRUST_PROXY;
  }
}

afterEach(restoreTrustProxy);

describe("assertSameOrigin", () => {
  it("rejects a cross-origin mutation", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://updater.local/api/x", {
          method: "POST",
          headers: { origin: "http://evil.local" },
        }),
      ),
    ).toThrow(/CSRF/);
  });

  it("rejects a scheme downgrade from https to http", () => {
    expect(() =>
      assertSameOrigin(
        new Request("https://updater.local/api/x", {
          method: "POST",
          headers: { origin: "http://updater.local" },
        }),
      ),
    ).toThrow(/CSRF/);
  });

  it("accepts a normalized same-origin mutation", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://updater.local:80/api/x", {
          method: "POST",
          headers: { origin: "http://UPDATER.local" },
        }),
      ),
    ).not.toThrow();
  });

  it("does not require Origin for safe methods", () => {
    expect(() => assertSameOrigin(new Request("http://updater.local/api/x"))).not.toThrow();
    expect(() =>
      assertSameOrigin(new Request("http://updater.local/api/x", { method: "HEAD" })),
    ).not.toThrow();
  });

  it.each(["PUT", "PATCH", "DELETE"])("requires Origin for %s", (method) => {
    expect(() => assertSameOrigin(new Request("http://updater.local/api/x", { method }))).toThrow(
      /CSRF/,
    );
  });

  it("rejects missing, null, malformed, and multiple Origin values", () => {
    const headerVariants: Array<Record<string, string>> = [
      {},
      { origin: "null" },
      { origin: "not a url" },
      { origin: "file:///etc/passwd" },
      { origin: "http://updater.local, http://evil.local" },
    ];
    for (const headers of headerVariants) {
      expect(() =>
        assertSameOrigin(new Request("http://updater.local/api/x", { method: "POST", headers })),
      ).toThrow(/CSRF/);
    }
  });

  it("rejects a mismatched host or port", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://updater.local:3000/api/x", {
          method: "POST",
          headers: { origin: "http://updater.local" },
        }),
      ),
    ).toThrow(/CSRF/);
    expect(() =>
      assertSameOrigin(
        new Request("http://updater.local/api/x", {
          method: "POST",
          headers: { origin: "http://other.local" },
        }),
      ),
    ).toThrow(/CSRF/);
  });

  it("uses the actual Host header when Next reports an internal request URL", () => {
    expect(() =>
      assertSameOrigin(
        new Request("http://localhost:3000/api/x", {
          method: "POST",
          headers: { host: "updater.local:3000", origin: "http://updater.local:3000" },
        }),
      ),
    ).not.toThrow();

    expect(() =>
      assertSameOrigin(
        new Request("http://localhost:3000/api/x", {
          method: "POST",
          headers: { host: "updater.local:3000", origin: "http://localhost:3000" },
        }),
      ),
    ).toThrow(/CSRF/);
  });

  it("rejects an invalid Host header instead of falling back to the internal URL", () => {
    for (const host of ["updater.local/path", "updater.local?x=1", "user@updater.local"]) {
      expect(() =>
        assertSameOrigin(
          new Request("http://localhost:3000/api/x", {
            method: "POST",
            headers: { host, origin: "http://updater.local" },
          }),
        ),
      ).toThrow(/CSRF/);
    }
  });

  it("trusts the forwarded scheme only when TRUST_PROXY is true", () => {
    const request = () =>
      new Request("http://updater.local/api/x", {
        method: "POST",
        headers: { origin: "https://updater.local", "x-forwarded-proto": "https" },
      });

    expect(() => assertSameOrigin(request())).toThrow(/CSRF/);

    process.env.TRUST_PROXY = "true";
    expect(() => assertSameOrigin(request())).not.toThrow();
  });

  it("uses the last valid forwarded scheme", () => {
    const request = new Request("http://updater.local/api/x", {
      method: "POST",
      headers: { origin: "https://updater.local", "x-forwarded-proto": "https, https" },
    });

    expect(() => assertSameOrigin(request, true)).not.toThrow();
  });
});

describe("getClientIp", () => {
  it("ignores spoofable forwarded headers when the proxy is not trusted", () => {
    const request = new Request("http://local", {
      headers: { "x-forwarded-for": "spoofed, 203.0.113.8" },
    });
    expect(getClientIp(request, false)).toBe("local");
  });

  it("uses the last valid forwarded address when the proxy is trusted", () => {
    const request = new Request("http://local", {
      headers: { "x-forwarded-for": "spoofed, 203.0.113.8" },
    });
    expect(getClientIp(request, true)).toBe("203.0.113.8");
  });

  it("skips invalid trailing values and handles IPv6", () => {
    expect(
      getClientIp(
        new Request("http://local", {
          headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.8, not-an-ip" },
        }),
        true,
      ),
    ).toBe("203.0.113.8");

    expect(
      getClientIp(
        new Request("http://local", {
          headers: { "x-forwarded-for": "203.0.113.8, 2001:db8::1" },
        }),
        true,
      ),
    ).toBe("2001:db8::1");
  });

  it("falls back to local when there is no valid forwarded address", () => {
    expect(getClientIp(new Request("http://local"), true)).toBe("local");
    expect(
      getClientIp(new Request("http://local", { headers: { "x-forwarded-for": "garbage" } }), true),
    ).toBe("local");
  });
});

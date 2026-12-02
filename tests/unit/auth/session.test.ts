import { decodeJwt, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import {
  createSessionToken,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  sessionCookieOptions,
  verifySessionToken,
} from "@/lib/auth/session";

const SECRET = "s".repeat(32);
const OTHER_SECRET = "x".repeat(32);

async function signedToken(
  claims: Record<string, unknown>,
  options: { issuer?: string; audience?: string; expiration?: number | string; alg?: string } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: options.alg ?? "HS256" })
    .setIssuer(options.issuer ?? "updater")
    .setAudience(options.audience ?? "updater-admin")
    .setIssuedAt()
    .setExpirationTime(options.expiration ?? "7d")
    .sign(new TextEncoder().encode(SECRET));
}

describe("session tokens", () => {
  it("creates an HS256 token that verifies with the same secret", async () => {
    const token = await createSessionToken(SECRET);
    expect(await verifySessionToken(token, SECRET)).toBe(true);
    expect(await verifySessionToken(token, OTHER_SECRET)).toBe(false);
  });

  it("creates the expected issuer, audience, algorithm and seven-day expiry", async () => {
    const token = await createSessionToken(SECRET);
    const payload = decodeJwt(token);
    const header = JSON.parse(
      Buffer.from(token.split(".")[0]!, "base64url").toString("utf8"),
    ) as Record<string, unknown>;

    expect(header.alg).toBe("HS256");
    expect(payload.iss).toBe("updater");
    expect(payload.aud).toBe("updater-admin");
    expect(payload.sub).toBe("admin");
    expect(typeof payload.exp).toBe("number");
    expect(typeof payload.iat).toBe("number");
    expect(payload.exp! - payload.iat!).toBe(SESSION_TTL_SECONDS);
  });

  it("uses the fixed cookie name and secure cookie attributes", () => {
    expect(SESSION_COOKIE).toBe("updater_session");
    expect(sessionCookieOptions(true)).toEqual({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: true,
      maxAge: SESSION_TTL_SECONDS,
    });
    expect(sessionCookieOptions(false).secure).toBe(false);
  });

  it("rejects malformed, tampered, expired and non-expiring tokens", async () => {
    const token = await createSessionToken(SECRET);
    expect(await verifySessionToken(`${token}x`, SECRET)).toBe(false);
    expect(await verifySessionToken("not-a-jwt", SECRET)).toBe(false);
    expect(await verifySessionToken("", SECRET)).toBe(false);

    const expired = await signedToken(
      { sub: "admin" },
      { expiration: Math.floor(Date.now() / 1000) - 60 },
    );
    expect(await verifySessionToken(expired, SECRET)).toBe(false);

    const noExpiry = await new SignJWT({ sub: "admin" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("updater")
      .setAudience("updater-admin")
      .setIssuedAt()
      .sign(new TextEncoder().encode(SECRET));
    expect(await verifySessionToken(noExpiry, SECRET)).toBe(false);
  });

  it("rejects a valid signature with the wrong issuer, audience or algorithm", async () => {
    expect(
      await verifySessionToken(await signedToken({ sub: "admin" }, { issuer: "other" }), SECRET),
    ).toBe(false);
    expect(
      await verifySessionToken(await signedToken({ sub: "admin" }, { audience: "other" }), SECRET),
    ).toBe(false);
    expect(
      await verifySessionToken(await signedToken({ sub: "admin" }, { alg: "HS512" }), SECRET),
    ).toBe(false);
  });
});

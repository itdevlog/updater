import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";

import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  createSessionToken,
  sessionCookieOptions,
  verifySessionToken,
} from "@/lib/auth/session";

const secret = "s".repeat(32);

describe("session tokens", () => {
  it("creates a token that verifies with the same secret", async () => {
    const token = await createSessionToken(secret);

    expect(token.split(".")).toHaveLength(3);
    await expect(verifySessionToken(token, secret)).resolves.toBe(true);
  });

  it("rejects a token signed with another secret", async () => {
    const token = await createSessionToken(secret);

    await expect(verifySessionToken(token, "x".repeat(32))).resolves.toBe(false);
  });

  it("rejects tampered and malformed tokens", async () => {
    const token = await createSessionToken(secret);

    await expect(verifySessionToken(`${token}x`, secret)).resolves.toBe(false);
    await expect(verifySessionToken("", secret)).resolves.toBe(false);
    await expect(verifySessionToken("not-a-jwt", secret)).resolves.toBe(false);
  });

  it("only accepts HS256 tokens", async () => {
    const token = await new SignJWT({ role: "admin" })
      .setProtectedHeader({ alg: "HS512" })
      .setSubject("admin")
      .setExpirationTime("7d")
      .sign(new TextEncoder().encode(secret));

    await expect(verifySessionToken(token, secret)).resolves.toBe(false);
  });

  it("requires a secret of at least 32 characters", async () => {
    await expect(createSessionToken("short")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(verifySessionToken("a.b.c", "short")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });
});

describe("session cookie", () => {
  it("uses the updater_session cookie name", () => {
    expect(SESSION_COOKIE).toBe("updater_session");
  });

  it("hardens the cookie and honours the secure flag", () => {
    expect(SESSION_TTL_SECONDS).toBe(7 * 24 * 60 * 60);
    expect(sessionCookieOptions(true)).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
    expect(sessionCookieOptions(false)).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
  });
});

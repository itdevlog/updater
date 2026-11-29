import { SignJWT, jwtVerify } from "jose";

import { UpdaterError } from "@/lib/errors";

export const SESSION_COOKIE = "updater_session";

/** Seven days, matching the session cookie lifetime. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const SESSION_ALGORITHM = "HS256";
const SESSION_SUBJECT = "admin";

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
}

function secretKey(secret: string): Uint8Array {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new UpdaterError("CONFIG_INVALID", "SESSION_SECRET must be at least 32 characters");
  }

  return new TextEncoder().encode(secret);
}

export async function createSessionToken(secret: string): Promise<string> {
  return new SignJWT({ role: "admin" })
    .setProtectedHeader({ alg: SESSION_ALGORITHM, typ: "JWT" })
    .setSubject(SESSION_SUBJECT)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secretKey(secret));
}

/**
 * Verifies the signature, algorithm and expiry of a session token. Any token
 * problem is reported as `false`; an invalid server secret is a configuration
 * error and is thrown instead.
 */
export async function verifySessionToken(token: string, secret: string): Promise<boolean> {
  const key = secretKey(secret);

  try {
    await jwtVerify(token, key, { algorithms: [SESSION_ALGORITHM] });
    return true;
  } catch {
    return false;
  }
}

export function sessionCookieOptions(secure: boolean): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

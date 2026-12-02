import { jwtVerify, SignJWT } from "jose";

export const SESSION_COOKIE = "updater_session";
export const SESSION_ISSUER = "updater";
export const SESSION_AUDIENCE = "updater-admin";
export const SESSION_SUBJECT = "admin";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const ALGORITHM = "HS256";

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
}

export function sessionCookieOptions(secure: boolean): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    maxAge: SESSION_TTL_SECONDS,
  };
}

export async function createSessionToken(secret: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: ALGORITHM, typ: "JWT" })
    .setSubject(SESSION_SUBJECT)
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secretKey(secret));
}

/**
 * Verifies only HS256 tokens issued by this application for the admin
 * audience. Any malformed, expired, unsigned or differently-signed token is
 * treated as unauthenticated and never throws.
 */
export async function verifySessionToken(token: string, secret: string): Promise<boolean> {
  if (token.length === 0 || secret.length === 0) {
    return false;
  }

  try {
    await jwtVerify(token, secretKey(secret), {
      algorithms: [ALGORITHM],
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
      requiredClaims: ["exp", "sub"],
      clockTolerance: 0,
    });
    return true;
  } catch {
    return false;
  }
}

function secretKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

import { cookies } from "next/headers";

import { loadEnv } from "@/lib/config/env";
import { UpdaterError } from "@/lib/errors";

import { SESSION_COOKIE, verifySessionToken } from "./session";

function readCookie(cookieHeader: string | null, name: string): string | undefined {
  if (cookieHeader === null) {
    return undefined;
  }

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = part.slice(0, separator).trim();
    if (key === name) {
      const value = part.slice(separator + 1).trim();
      return value === "" ? undefined : value;
    }
  }

  return undefined;
}

async function sessionTokenFromCookies(request?: Request): Promise<string | undefined> {
  if (request !== undefined) {
    return readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  }

  return (await cookies()).get(SESSION_COOKIE)?.value;
}

/**
 * Throws `UNAUTHORIZED` unless the request carries a valid session cookie.
 *
 * Route handlers should pass their request. Server components can omit it to
 * read the cookie store instead.
 */
export async function requireSession(request?: Request): Promise<void> {
  const token = await sessionTokenFromCookies(request);
  if (token === undefined) {
    throw new UpdaterError("UNAUTHORIZED", "Authentication required");
  }

  const { sessionSecret } = loadEnv();
  const valid = await verifySessionToken(token, sessionSecret);
  if (!valid) {
    throw new UpdaterError("UNAUTHORIZED", "Authentication required");
  }
}

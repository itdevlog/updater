import { UpdaterError } from "@/lib/errors";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";

const MIN_SESSION_SECRET_LENGTH = 32;

/**
 * Rejects the request unless it carries a valid admin session cookie. The
 * failure is deliberately identical for missing, malformed, expired and
 * wrongly-signed tokens.
 */
export async function requireSession(request: Request): Promise<void> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  const secret = process.env.SESSION_SECRET;

  if (
    token === undefined ||
    secret === undefined ||
    secret.length < MIN_SESSION_SECRET_LENGTH ||
    !(await verifySessionToken(token, secret))
  ) {
    throw new UpdaterError("UNAUTHORIZED", "Authentication required");
  }
}

function readCookie(header: string | null, name: string): string | undefined {
  if (header === null) {
    return undefined;
  }

  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    if (trimmed.slice(0, separator) === name) {
      const value = trimmed.slice(separator + 1);
      return value.length > 0 ? value : undefined;
    }
  }

  return undefined;
}

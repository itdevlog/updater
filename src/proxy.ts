import { NextResponse, type NextRequest } from "next/server";
import { jsonError } from "@/lib/api/response";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";

const PUBLIC_PATHS = new Set(["/login", "/login/", "/api/auth/login", "/api/health"]);

const MIN_SESSION_SECRET_LENGTH = 32;

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;

  if (PUBLIC_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  if (await hasValidSession(request)) {
    return NextResponse.next();
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return jsonError("UNAUTHORIZED", "Authentication required", 401);
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";
  loginUrl.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

async function hasValidSession(request: NextRequest): Promise<boolean> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  const secret = process.env.SESSION_SECRET;

  if (token === undefined || secret === undefined || secret.length < MIN_SESSION_SECRET_LENGTH) {
    return false;
  }

  return verifySessionToken(token, secret);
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

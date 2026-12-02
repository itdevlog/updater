import { isIP } from "node:net";
import { UpdaterError } from "@/lib/errors";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const DEFAULT_IP = "local";

export function assertSameOrigin(
  request: Request,
  trustProxy: boolean = trustProxyFromEnv(),
  force: boolean = false,
): void {
  if (!force && !MUTATING_METHODS.has(request.method.toUpperCase())) {
    return;
  }

  const origin = parseSingleOrigin(request.headers.get("origin"));
  if (origin === undefined) {
    throw csrfError("A single valid Origin header is required");
  }

  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    throw csrfError("The request URL is invalid");
  }

  const scheme = requestScheme(request, requestUrl, trustProxy);
  const host = requestHost(request, requestUrl, scheme);
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(`${scheme}://${host}`).origin;
  } catch {
    throw csrfError("The request host is invalid");
  }

  if (origin !== expectedOrigin) {
    throw csrfError("The Origin header does not match the request origin");
  }
}

export function getClientIp(request: Request, trustProxy: boolean): string {
  if (!trustProxy) {
    return DEFAULT_IP;
  }

  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor === null) {
    return DEFAULT_IP;
  }

  const values = forwardedFor.split(",");
  for (let index = values.length - 1; index >= 0; index--) {
    const candidate = values[index]?.trim();
    if (candidate !== undefined && isIP(candidate) !== 0) {
      return candidate;
    }
  }

  return DEFAULT_IP;
}

/** A single `TRUST_PROXY=true` is the only value that enables proxy trust. */
export function trustProxyFromEnv(source: NodeJS.ProcessEnv = process.env): boolean {
  return source.TRUST_PROXY === "true";
}

function requestHost(request: Request, requestUrl: URL, scheme: string): string {
  const hostHeader = request.headers.get("host")?.trim();
  if (hostHeader === undefined || hostHeader.length === 0) {
    // Synthetic Request objects in tests do not populate Host; real HTTP
    // requests always do.
    return requestUrl.host;
  }

  let parsed: URL;
  try {
    parsed = new URL(`${scheme}://${hostHeader}`);
  } catch {
    throw csrfError("The Host header is invalid");
  }

  if (
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.pathname !== "/" ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw csrfError("The Host header is invalid");
  }

  // Next.js constructs request.url from its own listen address, so the actual
  // Host header is authoritative for same-origin comparisons.
  return parsed.host;
}

function requestScheme(request: Request, requestUrl: URL, trustProxy: boolean): string {
  if (trustProxy) {
    const forwardedProto = lastHeaderValue(request.headers.get("x-forwarded-proto"));
    if (forwardedProto === "http" || forwardedProto === "https") {
      return forwardedProto;
    }
  }

  return requestUrl.protocol.slice(0, -1);
}

function lastHeaderValue(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }

  const parts = value.split(",");
  for (let index = parts.length - 1; index >= 0; index--) {
    const candidate = parts[index]?.trim();
    if (candidate !== undefined && candidate.length > 0) {
      return candidate;
    }
  }

  return undefined;
}

function parseSingleOrigin(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }

  const trimmed = value.trim();
  // Multiple Origin fields are merged with a comma by the Headers API; an
  // origin itself can never contain a comma.
  if (trimmed.length === 0 || trimmed.includes(",")) {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function csrfError(message: string): UpdaterError {
  return new UpdaterError("CSRF_REJECTED", `CSRF check failed: ${message}`);
}

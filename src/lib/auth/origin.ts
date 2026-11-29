import { UpdaterError } from "@/lib/errors";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Rejects cross-site mutating requests by comparing the `Origin` host with the
 * request `Host` header. Requests without a parsable origin are rejected.
 */
export function assertSameOrigin(request: Request): void {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
    return;
  }

  const origin = request.headers.get("origin");
  if (origin === null || origin === "") {
    throw new UpdaterError("CSRF_REJECTED", "CSRF check failed: Origin header is required");
  }

  const host = request.headers.get("host");
  if (host === null || host === "") {
    throw new UpdaterError("CSRF_REJECTED", "CSRF check failed: Host header is required");
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new UpdaterError("CSRF_REJECTED", "CSRF check failed: invalid Origin header");
  }

  if (originHost.toLowerCase() !== host.toLowerCase()) {
    throw new UpdaterError("CSRF_REJECTED", "CSRF check failed: origin does not match host");
  }
}

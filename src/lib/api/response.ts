import { NextResponse } from "next/server";
import { UpdaterError, type ErrorCode } from "@/lib/errors";

const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  CONFIG_INVALID: 500,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  CSRF_REJECTED: 403,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  SSH_CONNECT_FAILED: 502,
  SSH_AUTH_FAILED: 502,
  HOST_KEY_UNCONFIRMED: 409,
  HOST_KEY_MISMATCH: 409,
  KEY_NOT_FOUND: 400,
  KEY_PERMISSIONS: 400,
  KEY_DECRYPT_FAILED: 400,
  SSH_PASSWORD_INVALID: 400,
  SSH_PASSWORD_DECRYPT_FAILED: 400,
  KEY_EXISTS: 409,
  KEY_IN_USE: 409,
  KEY_INVALID: 400,
  COMMAND_TIMEOUT: 504,
  COMMAND_FAILED: 502,
  APPLY_NOT_SUPPORTED: 409,
  SERVICE_ENABLED: 409,
  JOB_NOT_CANCELLABLE: 409,
  PREVIEW_STALE: 409,
  APPLY_RETRY_REQUIRES_PREVIEW: 409,
  NOT_IMPLEMENTED: 501,
  INTERNAL: 500,
};

const GENERIC_MESSAGES: Partial<Record<ErrorCode, string>> = {
  CONFIG_INVALID: "Internal server error",
  INTERNAL: "Internal server error",
};

export function jsonOk(data: unknown, status = 200): NextResponse {
  return noStore(NextResponse.json(data, { status }));
}

export function jsonError(code: ErrorCode, message: string, status: number): NextResponse {
  return noStore(
    NextResponse.json(
      {
        error: {
          code,
          message,
        },
      },
      { status },
    ),
  );
}

/**
 * Central error boundary for API routes. Unexpected errors never expose their
 * message, stack, request data or configured secrets to the client.
 */
export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof UpdaterError) {
    return jsonError(
      error.code,
      GENERIC_MESSAGES[error.code] ?? error.message,
      STATUS_BY_CODE[error.code] ?? 500,
    );
  }

  return jsonError("INTERNAL", "Internal server error", 500);
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

import { NextResponse } from "next/server";

import { isUpdaterError, type ErrorCode } from "@/lib/errors";

const ERROR_STATUS: Record<ErrorCode, number> = {
  CONFIG_INVALID: 500,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  RATE_LIMITED: 429,
  CSRF_REJECTED: 403,
  NOT_FOUND: 404,
  SSH_CONNECT_FAILED: 502,
  SSH_AUTH_FAILED: 502,
  HOST_KEY_UNCONFIRMED: 409,
  HOST_KEY_MISMATCH: 409,
  KEY_NOT_FOUND: 404,
  KEY_PERMISSIONS: 400,
  KEY_DECRYPT_FAILED: 500,
  COMMAND_TIMEOUT: 504,
  COMMAND_FAILED: 502,
  GIT_DIRTY: 409,
  GIT_DIVERGED: 409,
  GIT_PULL_FAILED: 502,
  BUILD_FAILED: 502,
  RESTART_FAILED: 502,
  COMPOSE_PULL_FAILED: 502,
  COMPOSE_UP_FAILED: 502,
  COMPOSE_CONFIG_FAILED: 400,
  SUDO_REQUIRED: 403,
  APT_LOCKED: 409,
  APT_FAILED: 502,
  SYSTEMD_RESTART_FAILED: 502,
  APPLY_NOT_SUPPORTED: 400,
  SERVICE_ENABLED: 409,
  JOB_NOT_CANCELLABLE: 409,
  NOT_IMPLEMENTED: 501,
  INTERNAL: 500,
};

export interface ApiErrorPayload {
  error: {
    code: ErrorCode;
    message: string;
  };
}

export function statusForErrorCode(code: ErrorCode): number {
  return ERROR_STATUS[code];
}

export function jsonOk<T>(data: T, init?: ResponseInit): NextResponse<T> {
  return NextResponse.json(data, init);
}

export function jsonError(
  code: ErrorCode,
  message: string,
  status: number = statusForErrorCode(code),
): NextResponse<ApiErrorPayload> {
  return NextResponse.json({ error: { code, message } }, { status });
}

/**
 * Converts a thrown value into the standard JSON error envelope. Server-side
 * error details stay out of responses and unknown values become a generic 500.
 */
export function toErrorResponse(error: unknown): NextResponse<ApiErrorPayload> {
  if (!isUpdaterError(error)) {
    return jsonError("INTERNAL", "Internal server error", 500);
  }

  const status = statusForErrorCode(error.code);
  const message = status >= 500 ? "Internal server error" : error.message;

  return jsonError(error.code, message, status);
}

export const ERROR_CODES = [
  "CONFIG_INVALID",
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "RATE_LIMITED",
  "CSRF_REJECTED",
  "NOT_FOUND",
  "SSH_CONNECT_FAILED",
  "SSH_AUTH_FAILED",
  "HOST_KEY_UNCONFIRMED",
  "HOST_KEY_MISMATCH",
  "KEY_NOT_FOUND",
  "KEY_PERMISSIONS",
  "KEY_DECRYPT_FAILED",
  "SSH_PASSWORD_INVALID",
  "SSH_PASSWORD_DECRYPT_FAILED",
  "KEY_EXISTS",
  "KEY_IN_USE",
  "KEY_INVALID",
  "COMMAND_TIMEOUT",
  "COMMAND_FAILED",
  "GIT_DIRTY",
  "GIT_DIVERGED",
  "GIT_PULL_FAILED",
  "BUILD_FAILED",
  "RESTART_FAILED",
  "COMPOSE_PULL_FAILED",
  "COMPOSE_UP_FAILED",
  "COMPOSE_CONFIG_FAILED",
  "SUDO_REQUIRED",
  "APT_LOCKED",
  "APT_FAILED",
  "SYSTEMD_RESTART_FAILED",
  "APPLY_NOT_SUPPORTED",
  "SERVICE_ENABLED",
  "JOB_NOT_CANCELLABLE",
  "PREVIEW_STALE",
  "APPLY_RETRY_REQUIRES_PREVIEW",
  "NOT_IMPLEMENTED",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class UpdaterError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "UpdaterError";
    this.code = code;
  }
}

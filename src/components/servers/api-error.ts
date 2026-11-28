async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const data: unknown = await response.json();
    if (typeof data === "object" && data !== null && "error" in data) {
      const error = (data as { error?: unknown }).error;
      if (typeof error === "object" && error !== null && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string") {
          return code;
        }
      }
    }
  } catch {
    // Fall through to the caller-provided message.
  }

  return null;
}

/**
 * Maps an API error envelope to an i18n key. Shared by server CRUD dialogs,
 * where a 409 always means a duplicate connection.
 */
export async function apiErrorKey(response: Response, fallbackKey: string): Promise<string> {
  const code = await readErrorCode(response);
  if (code === null) {
    return fallbackKey;
  }
  if (response.status === 409 && code === "VALIDATION_ERROR") {
    return "servers.form.error.duplicate";
  }

  return `errors.${code}`;
}

/**
 * Maps an API error envelope to an i18n key without the duplicate-server
 * special case. Used by job-action buttons where 409 means "job already active".
 */
export async function actionErrorKey(response: Response, fallbackKey: string): Promise<string> {
  const code = await readErrorCode(response);
  return code === null ? fallbackKey : `errors.${code}`;
}

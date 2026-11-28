export async function apiErrorKey(response: Response, fallbackKey: string): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (typeof data === "object" && data !== null && "error" in data) {
      const error = (data as { error?: unknown }).error;
      if (typeof error === "object" && error !== null && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string") {
          if (response.status === 409 && code === "VALIDATION_ERROR") {
            return "servers.form.error.duplicate";
          }
          return `errors.${code}`;
        }
      }
    }
  } catch {
    // Fall through to the caller-provided message.
  }

  return fallbackKey;
}

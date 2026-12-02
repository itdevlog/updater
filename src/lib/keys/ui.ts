import { MAX_PRIVATE_KEY_BYTES } from "./limits";

/**
 * Client-side preflight for the `/keys` form. The server repeats every check;
 * this only avoids a pointless request and gives immediate localized feedback.
 */
export function keyUploadFormError(input: { name: string; privateKey: string }): string | null {
  if (input.name.trim().length === 0 || input.privateKey.trim().length === 0) {
    return "keys.form.required";
  }
  if (new TextEncoder().encode(input.privateKey).byteLength > MAX_PRIVATE_KEY_BYTES) {
    return "keys.form.fileTooLarge";
  }

  return null;
}

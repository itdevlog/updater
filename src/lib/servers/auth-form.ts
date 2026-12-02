import type { ServerAuthMethod, ServerDto } from "./types";

export const MAX_SERVER_PASSWORD_BYTES = 1024;

export interface ServerAuthState {
  authMethod: ServerAuthMethod;
  password: string;
}

export interface ServerAuthFields {
  server: ServerDto | null;
  authMethod: ServerAuthMethod;
  keyFile: string;
  password: string;
}

export interface ServerAuthPayload {
  authMethod: ServerAuthMethod;
  keyFile?: string;
  password?: string;
}

/**
 * The dialog always starts with an empty password. A stored password is never
 * sent to the browser or pre-filled into the form.
 */
export function initialServerAuthState(server: ServerDto | null): ServerAuthState {
  return {
    authMethod: server?.authMethod ?? "key",
    password: "",
  };
}

export function passwordByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/**
 * Client-side auth validation mirroring the API. A blank password is valid only
 * when an existing password server keeps its stored credential.
 */
export function serverAuthFormError(fields: ServerAuthFields): string | null {
  if (fields.authMethod === "key") {
    return fields.keyFile.length === 0 ? "servers.form.noKeys" : null;
  }

  if (fields.password.includes("\0")) {
    return "servers.form.passwordInvalid";
  }
  if (passwordByteLength(fields.password) > MAX_SERVER_PASSWORD_BYTES) {
    return "servers.form.passwordTooLong";
  }

  const canKeepStoredPassword =
    fields.server !== null && fields.server.authMethod === "password" && fields.server.hasPassword;

  if (fields.password.length === 0 && !canKeepStoredPassword) {
    return "servers.form.passwordRequired";
  }

  return null;
}

/**
 * Builds the credential subset sent to the API. A blank password is omitted so
 * an edit keeps the stored password; credentials from the other mode are
 * deliberately discarded.
 */
export function serverAuthPayload(fields: {
  authMethod: ServerAuthMethod;
  keyFile: string;
  password: string;
}): ServerAuthPayload {
  if (fields.authMethod === "password") {
    return {
      authMethod: "password",
      ...(fields.password.length === 0 ? {} : { password: fields.password }),
    };
  }

  return { authMethod: "key", keyFile: fields.keyFile };
}

export function authMethodLabelKey(method: ServerAuthMethod): string {
  return method === "password" ? "servers.auth.password" : "servers.auth.key";
}

export function serverCredentialsChanged(fields: {
  server: ServerDto | null;
  authMethod: ServerAuthMethod;
  keyFile: string;
  password: string;
}): boolean {
  if (fields.server === null) {
    return false;
  }
  if (fields.authMethod !== fields.server.authMethod) {
    return true;
  }
  if (fields.authMethod === "password") {
    return fields.password.length > 0;
  }

  return fields.keyFile !== (fields.server.keyFile ?? "");
}

/**
 * The API rejects identity + credential changes in one request because the new
 * credential cannot be verified before its host key is confirmed.
 */
export function serverIdentityCredentialConflict(fields: {
  server: ServerDto | null;
  identityChanged: boolean;
  authMethod: ServerAuthMethod;
  keyFile: string;
  password: string;
}): string | null {
  return fields.identityChanged && serverCredentialsChanged(fields)
    ? "servers.form.identityCredentialConflict"
    : null;
}

export type ServerAuthMethod = "key" | "password";

export interface ServerDto {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: ServerAuthMethod;
  keyFile: string | null;
  /** True when an encrypted password is stored; the password itself is never exposed. */
  hasPassword: boolean;
  hostKeyFingerprint: string | null;
  tags: string[];
  osName: string | null;
  osVersion: string | null;
  dockerVersion: string | null;
  composeVersion: string | null;
  systemdAvailable: boolean;
  aptAvailable: boolean;
  status: string;
  lastSeenAt: number | null;
  lastError: string | null;
  packagesCheckedAt: number | null;
  rebootRequired: boolean;
  lastCheckAt: number | null;
  lastAptCheckAt: number | null;
  lastSuccessfulCheckAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface KeyFileDto {
  name: string;
}

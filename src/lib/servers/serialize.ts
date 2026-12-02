import type { ServerRow } from "@/lib/db/schema";
import type { ServerDto } from "./types";

/** Converts the stored JSON tag string into the API/UI array representation. */
export function toServerDto(row: ServerRow): ServerDto {
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port,
    username: row.username,
    authMethod: row.authMethod === "password" ? "password" : "key",
    keyFile: row.keyFile,
    hasPassword: row.authMethod === "password" && row.passwordEncrypted !== null,
    hostKeyFingerprint: row.hostKeyFingerprint,
    tags: parseTags(row.tags),
    osName: row.osName,
    osVersion: row.osVersion,
    dockerVersion: row.dockerVersion,
    composeVersion: row.composeVersion,
    systemdAvailable: row.systemdAvailable,
    aptAvailable: row.aptAvailable,
    status: row.status,
    lastSeenAt: row.lastSeenAt,
    lastError: row.lastError,
    packagesCheckedAt: row.packagesCheckedAt,
    rebootRequired: row.rebootRequired,
    lastCheckAt: row.lastCheckAt,
    lastAptCheckAt: row.lastAptCheckAt,
    lastSuccessfulCheckAt: row.lastSuccessfulCheckAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);

    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

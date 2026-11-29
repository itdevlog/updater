import { asc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";

import { UpdaterError } from "@/lib/errors";

import type { Database } from "../client";
import { servers, type ServerRow } from "../schema";

export type { ServerRow } from "../schema";

export type ServerStatus = "online" | "offline" | "unknown";

export interface NewServerInput {
  name: string;
  host: string;
  port?: number;
  username: string;
  keyFile: string;
  hostKeyFingerprint?: string | null;
  tags?: string[];
}

export type ServerPatch = Partial<NewServerInput>;

export interface ServerDiscoveryInfo {
  osName?: string | null;
  osVersion?: string | null;
  dockerVersion?: string | null;
  composeVersion?: string | null;
  systemdAvailable?: boolean;
  aptAvailable?: boolean;
}

export interface ServerStatusUpdate {
  status: ServerStatus;
  lastSeenAt?: number | null;
  lastError?: string | null;
}

export interface ServerCheckTimes {
  lastCheckAt?: number | null;
  lastAptCheckAt?: number | null;
}

export function createServer(db: Database, input: NewServerInput): ServerRow {
  const now = Date.now();
  const row = db
    .insert(servers)
    .values({
      id: nanoid(),
      name: input.name,
      host: input.host,
      port: input.port ?? 22,
      username: input.username,
      keyFile: input.keyFile,
      hostKeyFingerprint: input.hostKeyFingerprint ?? null,
      tags: input.tags ?? [],
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();

  if (row === undefined) {
    throw new UpdaterError("INTERNAL", "Failed to create server");
  }

  return row;
}

export function getServer(db: Database, id: string): ServerRow | undefined {
  return db.select().from(servers).where(eq(servers.id, id)).get();
}

export function listServers(db: Database): ServerRow[] {
  return db.select().from(servers).orderBy(asc(servers.name), asc(servers.id)).all();
}

export function updateServer(db: Database, id: string, patch: ServerPatch): ServerRow | undefined {
  const values: Partial<typeof servers.$inferInsert> = { updatedAt: Date.now() };

  if (patch.name !== undefined) values.name = patch.name;
  if (patch.host !== undefined) values.host = patch.host;
  if (patch.port !== undefined) values.port = patch.port;
  if (patch.username !== undefined) values.username = patch.username;
  if (patch.keyFile !== undefined) values.keyFile = patch.keyFile;
  if (patch.hostKeyFingerprint !== undefined) {
    values.hostKeyFingerprint = patch.hostKeyFingerprint;
  }
  if (patch.tags !== undefined) values.tags = patch.tags;

  return db.update(servers).set(values).where(eq(servers.id, id)).returning().get();
}

export function setServerFingerprint(
  db: Database,
  id: string,
  fingerprint: string | null,
): ServerRow | undefined {
  return db
    .update(servers)
    .set({ hostKeyFingerprint: fingerprint, updatedAt: Date.now() })
    .where(eq(servers.id, id))
    .returning()
    .get();
}

export function updateServerDiscovery(
  db: Database,
  id: string,
  info: ServerDiscoveryInfo,
): ServerRow | undefined {
  const values: Partial<typeof servers.$inferInsert> = { updatedAt: Date.now() };

  if (info.osName !== undefined) values.osName = info.osName;
  if (info.osVersion !== undefined) values.osVersion = info.osVersion;
  if (info.dockerVersion !== undefined) values.dockerVersion = info.dockerVersion;
  if (info.composeVersion !== undefined) values.composeVersion = info.composeVersion;
  if (info.systemdAvailable !== undefined) values.systemdAvailable = info.systemdAvailable;
  if (info.aptAvailable !== undefined) values.aptAvailable = info.aptAvailable;

  return db.update(servers).set(values).where(eq(servers.id, id)).returning().get();
}

export function updateServerStatus(
  db: Database,
  id: string,
  update: ServerStatusUpdate,
): ServerRow | undefined {
  const values: Partial<typeof servers.$inferInsert> = {
    status: update.status,
    updatedAt: Date.now(),
  };

  if (update.lastSeenAt !== undefined) values.lastSeenAt = update.lastSeenAt;
  if (update.lastError !== undefined) values.lastError = update.lastError;

  return db.update(servers).set(values).where(eq(servers.id, id)).returning().get();
}

/** Updates the reboot-required flag after an apt check or apply. */
export function setServerRebootRequired(
  db: Database,
  id: string,
  rebootRequired: boolean,
): ServerRow | undefined {
  return db
    .update(servers)
    .set({ rebootRequired, updatedAt: Date.now() })
    .where(eq(servers.id, id))
    .returning()
    .get();
}

export function setServerCheckTimes(
  db: Database,
  id: string,
  times: ServerCheckTimes,
): ServerRow | undefined {
  const values: Partial<typeof servers.$inferInsert> = { updatedAt: Date.now() };

  if (times.lastCheckAt !== undefined) values.lastCheckAt = times.lastCheckAt;
  if (times.lastAptCheckAt !== undefined) values.lastAptCheckAt = times.lastAptCheckAt;

  return db.update(servers).set(values).where(eq(servers.id, id)).returning().get();
}

export function deleteServer(db: Database, id: string): boolean {
  const result = db.delete(servers).where(eq(servers.id, id)).run();
  return result.changes > 0;
}

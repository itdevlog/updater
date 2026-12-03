import { asc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "@/lib/db/client";
import { servers, type NewServerRow, type ServerRow } from "@/lib/db/schema";
import { UpdaterError } from "@/lib/errors";
import type { ServerAuthMethod } from "@/lib/ssh/types";
import { deleteBatchItemsForServer } from "./jobs";

export type ServerStatus = "online" | "offline" | "unknown";

export interface NewServerInput {
  /** Callers may allocate the id first so password encryption can bind AAD to it. */
  id?: string;
  name: string;
  host: string;
  port?: number;
  username: string;
  authMethod?: ServerAuthMethod;
  keyFile?: string | null;
  passwordEncrypted?: string | null;
  hostKeyFingerprint?: string | null;
  tags?: string[];
  osName?: string | null;
  osVersion?: string | null;
  dockerVersion?: string | null;
  composeVersion?: string | null;
  systemdAvailable?: boolean;
  aptAvailable?: boolean;
  status?: ServerStatus;
  lastSeenAt?: number | null;
  lastError?: string | null;
  packagesCheckedAt?: number | null;
  rebootRequired?: boolean;
  lastCheckAt?: number | null;
  lastCheckCompletedAt?: number | null;
  lastCheckErrorAt?: number | null;
  lastAptCheckAt?: number | null;
  lastAptCompletedAt?: number | null;
  lastAptErrorAt?: number | null;
  lastSuccessfulCheckAt?: number | null;
}

export type UpdateServerInput = Partial<NewServerInput>;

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
  lastCheckCompletedAt?: number | null;
  lastCheckErrorAt?: number | null;
  lastAptCheckAt?: number | null;
  lastAptCompletedAt?: number | null;
  lastAptErrorAt?: number | null;
  lastSuccessfulCheckAt?: number | null;
}

export type { ServerRow };

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

function requireServer(db: Database, id: string): ServerRow {
  const server = getServer(db, id);
  if (server === undefined) {
    throw new UpdaterError("NOT_FOUND", `Server ${id} not found`);
  }

  return server;
}

export function createServer(db: Database, input: NewServerInput): ServerRow {
  const id = input.id ?? nanoid();
  const now = Date.now();
  const { tags, authMethod, ...rest } = input;

  const values = {
    ...(definedOnly(rest) as Partial<NewServerRow>),
    id,
    authMethod: authMethod ?? "key",
    tags: JSON.stringify(tags ?? []),
    createdAt: now,
    updatedAt: now,
  } as NewServerRow;

  db.insert(servers).values(values).run();

  return requireServer(db, id);
}

export function getServer(db: Database, id: string): ServerRow | undefined {
  return db.select().from(servers).where(eq(servers.id, id)).get();
}

export function listServers(db: Database): ServerRow[] {
  return db.select().from(servers).orderBy(asc(servers.name), asc(servers.id)).all();
}

export function updateServer(db: Database, id: string, patch: UpdateServerInput): ServerRow {
  requireServer(db, id);

  const { tags, ...rest } = patch;
  const values = definedOnly(rest) as Partial<NewServerRow>;
  if (tags !== undefined) {
    values.tags = JSON.stringify(tags);
  }
  values.updatedAt = Date.now();

  db.update(servers).set(values).where(eq(servers.id, id)).run();

  return requireServer(db, id);
}

export function setServerFingerprint(
  db: Database,
  id: string,
  fingerprint: string | null,
): ServerRow {
  requireServer(db, id);

  db.update(servers)
    .set({ hostKeyFingerprint: fingerprint, updatedAt: Date.now() })
    .where(eq(servers.id, id))
    .run();

  return requireServer(db, id);
}

export function updateServerDiscovery(
  db: Database,
  id: string,
  info: ServerDiscoveryInfo,
): ServerRow {
  requireServer(db, id);

  db.update(servers)
    .set({ ...definedOnly(info), updatedAt: Date.now() })
    .where(eq(servers.id, id))
    .run();

  return requireServer(db, id);
}

export function updateServerStatus(
  db: Database,
  id: string,
  update: ServerStatusUpdate,
): ServerRow {
  requireServer(db, id);
  const now = Date.now();
  const values: Partial<NewServerRow> = { status: update.status, updatedAt: now };

  if (update.lastSeenAt !== undefined) {
    values.lastSeenAt = update.lastSeenAt;
  } else if (update.status === "online") {
    values.lastSeenAt = now;
  }

  if (update.lastError !== undefined) {
    values.lastError = update.lastError;
  } else if (update.status === "online") {
    values.lastError = null;
  }

  db.update(servers).set(values).where(eq(servers.id, id)).run();

  return requireServer(db, id);
}

export function setServerCheckTimes(
  db: Database,
  id: string,
  times: ServerCheckTimes,
  now: number = Date.now(),
): ServerRow {
  requireServer(db, id);
  const values: Partial<NewServerRow> = { updatedAt: now };

  if (times.lastCheckAt !== undefined) {
    values.lastCheckAt = times.lastCheckAt;
  }
  if (times.lastCheckCompletedAt !== undefined) {
    values.lastCheckCompletedAt = times.lastCheckCompletedAt;
  }
  if (times.lastCheckErrorAt !== undefined) {
    values.lastCheckErrorAt = times.lastCheckErrorAt;
  }
  if (times.lastAptCheckAt !== undefined) {
    values.lastAptCheckAt = times.lastAptCheckAt;
  }
  if (times.lastAptCompletedAt !== undefined) {
    values.lastAptCompletedAt = times.lastAptCompletedAt;
  }
  if (times.lastAptErrorAt !== undefined) {
    values.lastAptErrorAt = times.lastAptErrorAt;
  }
  if (times.lastSuccessfulCheckAt !== undefined) {
    values.lastSuccessfulCheckAt = times.lastSuccessfulCheckAt;
  }

  db.update(servers).set(values).where(eq(servers.id, id)).run();

  return requireServer(db, id);
}

export function deleteServer(db: Database, id: string): boolean {
  deleteBatchItemsForServer(db, id);

  return db.delete(servers).where(eq(servers.id, id)).run().changes > 0;
}

import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/**
 * All identifiers are nanoid strings (21 characters), timestamps are integer
 * epoch milliseconds in UTC, booleans are stored as INTEGER 0/1, and JSON
 * payloads are stored as TEXT.
 */
export const servers = sqliteTable(
  "servers",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    host: text("host").notNull(),
    port: integer("port").notNull().default(22),
    username: text("username").notNull(),
    authMethod: text("authMethod").notNull().default("key"),
    keyFile: text("keyFile"),
    passwordEncrypted: text("passwordEncrypted"),
    hostKeyFingerprint: text("hostKeyFingerprint"),
    tags: text("tags").notNull().default("[]"),
    osName: text("osName"),
    osVersion: text("osVersion"),
    dockerVersion: text("dockerVersion"),
    composeVersion: text("composeVersion"),
    systemdAvailable: integer("systemdAvailable", { mode: "boolean" }).notNull().default(false),
    aptAvailable: integer("aptAvailable", { mode: "boolean" }).notNull().default(false),
    status: text("status").notNull().default("unknown"),
    lastSeenAt: integer("lastSeenAt"),
    lastError: text("lastError"),
    packagesCheckedAt: integer("packagesCheckedAt"),
    rebootRequired: integer("rebootRequired", { mode: "boolean" }).notNull().default(false),
    lastCheckAt: integer("lastCheckAt"),
    lastCheckCompletedAt: integer("lastCheckCompletedAt"),
    lastCheckErrorAt: integer("lastCheckErrorAt"),
    lastAptCheckAt: integer("lastAptCheckAt"),
    lastAptCompletedAt: integer("lastAptCompletedAt"),
    lastAptErrorAt: integer("lastAptErrorAt"),
    lastSuccessfulCheckAt: integer("lastSuccessfulCheckAt"),
    createdAt: integer("createdAt").notNull(),
    updatedAt: integer("updatedAt").notNull(),
  },
  (table) => [
    uniqueIndex("servers_host_port_username_unique").on(table.host, table.port, table.username),
    index("servers_status_idx").on(table.status),
  ],
);

export const services = sqliteTable(
  "services",
  {
    id: text("id").primaryKey(),
    serverId: text("serverId")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    name: text("name").notNull(),
    identifier: text("identifier").notNull(),
    path: text("path"),
    config: text("config").notNull().default("{}"),
    state: text("state").notNull().default("discovered"),
    previousState: text("previousState"),
    status: text("status").notNull().default("unknown"),
    currentVersion: text("currentVersion"),
    availableVersion: text("availableVersion"),
    updateAvailable: integer("updateAvailable", { mode: "boolean" }).notNull().default(false),
    lastCheckedAt: integer("lastCheckedAt"),
    lastAppliedAt: integer("lastAppliedAt"),
    lastError: text("lastError"),
    createdAt: integer("createdAt").notNull(),
    updatedAt: integer("updatedAt").notNull(),
  },
  (table) => [
    uniqueIndex("services_server_type_identifier_unique").on(
      table.serverId,
      table.type,
      table.identifier,
    ),
    index("services_server_state_idx").on(table.serverId, table.state),
    index("services_state_status_idx").on(table.state, table.status),
  ],
);

export const serviceChecks = sqliteTable(
  "service_checks",
  {
    id: text("id").primaryKey(),
    serviceId: text("serviceId")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    checkedAt: integer("checkedAt").notNull(),
    status: text("status").notNull(),
    currentVersion: text("currentVersion"),
    availableVersion: text("availableVersion"),
    details: text("details").notNull().default("{}"),
  },
  (table) => [
    index("service_checks_service_checked_idx").on(table.serviceId, sql`${table.checkedAt} desc`),
  ],
);

export const packageUpdates = sqliteTable(
  "package_updates",
  {
    serverId: text("serverId")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    package: text("package").notNull(),
    currentVersion: text("currentVersion").notNull(),
    newVersion: text("newVersion").notNull(),
    isSecurity: integer("isSecurity", { mode: "boolean" }).notNull().default(false),
    checkedAt: integer("checkedAt").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.serverId, table.package] }),
    index("package_updates_server_idx").on(table.serverId),
  ],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    serverId: text("serverId")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    serviceId: text("serviceId").references(() => services.id, { onDelete: "set null" }),
    batchId: text("batchId"),
    status: text("status").notNull().default("queued"),
    createdAt: integer("createdAt").notNull(),
    startedAt: integer("startedAt"),
    finishedAt: integer("finishedAt"),
    exitCode: integer("exitCode"),
    errorCode: text("errorCode"),
    errorMessage: text("errorMessage"),
    logBytes: integer("logBytes").notNull().default(0),
    createdBy: text("createdBy").notNull().default("user"),
    cancelRequestedAt: integer("cancelRequestedAt"),
    payload: text("payload"),
    result: text("result"),
  },
  (table) => [
    index("jobs_status_created_idx").on(table.status, table.createdAt),
    index("jobs_server_created_idx").on(table.serverId, sql`${table.createdAt} desc`),
    index("jobs_service_created_idx").on(table.serviceId, sql`${table.createdAt} desc`),
    index("jobs_batch_idx").on(table.batchId),
  ],
);

/**
 * One row per item requested by a bulk action. The ledger outlives the
 * immediate HTTP response so `/jobs?batchId=` can show created, skipped,
 * unsupported and failed outcomes consistently across pages.
 */
export const batchItems = sqliteTable(
  "batch_items",
  {
    id: text("id").primaryKey(),
    batchId: text("batchId").notNull(),
    position: integer("position").notNull(),
    // Deliberately not a FK: the ledger must retain requested ids that no
    // longer exist. Explicit cleanup runs when a service/server is deleted.
    serviceId: text("serviceId").notNull(),
    outcome: text("outcome").notNull(),
    jobId: text("jobId"),
    errorCode: text("errorCode"),
    errorMessage: text("errorMessage"),
    createdAt: integer("createdAt").notNull(),
  },
  (table) => [
    uniqueIndex("batch_items_batch_position_unique").on(table.batchId, table.position),
    index("batch_items_batch_idx").on(table.batchId),
    index("batch_items_service_idx").on(table.serviceId),
  ],
);

export const jobLogs = sqliteTable(
  "job_logs",
  {
    jobId: text("jobId")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    stream: text("stream").notNull(),
    chunk: text("chunk").notNull(),
    createdAt: integer("createdAt").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.seq] }),
    index("job_logs_job_seq_idx").on(table.jobId, table.seq),
  ],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updatedAt").notNull(),
});

/**
 * Metadata for SSH private keys that live as files in `KEYS_DIR`. The private
 * key itself is never stored in SQLite; only an optional AES-256-GCM encrypted
 * passphrase is persisted here.
 */
export const sshKeys = sqliteTable("ssh_keys", {
  name: text("name").primaryKey(),
  keyType: text("keyType"),
  passphraseEncrypted: text("passphraseEncrypted"),
  createdAt: integer("createdAt").notNull(),
  updatedAt: integer("updatedAt").notNull(),
});

export type ServerRow = typeof servers.$inferSelect;
export type NewServerRow = typeof servers.$inferInsert;
export type ServiceRow = typeof services.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
export type JobLogRow = typeof jobLogs.$inferSelect;
export type PackageUpdateRow = typeof packageUpdates.$inferSelect;
export type ServiceCheckRow = typeof serviceChecks.$inferSelect;
export type BatchItemRow = typeof batchItems.$inferSelect;
export type SettingsRow = typeof settings.$inferSelect;
export type SshKeyRow = typeof sshKeys.$inferSelect;
export type NewSshKeyRow = typeof sshKeys.$inferInsert;

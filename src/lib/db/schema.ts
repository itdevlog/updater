import { desc } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const primaryId = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => nanoid());

const createdAtColumn = (name = "createdAt") =>
  integer(name)
    .notNull()
    .$defaultFn(() => Date.now());

export const servers = sqliteTable(
  "servers",
  {
    id: primaryId(),
    name: text("name").notNull(),
    host: text("host").notNull(),
    port: integer("port").notNull().default(22),
    username: text("username").notNull(),
    keyFile: text("keyFile").notNull(),
    hostKeyFingerprint: text("hostKeyFingerprint"),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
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
    lastAptCheckAt: integer("lastAptCheckAt"),
    createdAt: createdAtColumn(),
    updatedAt: createdAtColumn("updatedAt"),
  },
  (table) => [
    uniqueIndex("servers_host_port_username_uq").on(table.host, table.port, table.username),
    index("servers_status_idx").on(table.status),
  ],
);

export const services = sqliteTable(
  "services",
  {
    id: primaryId(),
    serverId: text("serverId")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    name: text("name").notNull(),
    identifier: text("identifier").notNull(),
    path: text("path"),
    config: text("config").notNull().default("{}"),
    state: text("state").notNull().default("discovered"),
    status: text("status").notNull().default("unknown"),
    currentVersion: text("currentVersion"),
    availableVersion: text("availableVersion"),
    updateAvailable: integer("updateAvailable", { mode: "boolean" }).notNull().default(false),
    lastCheckedAt: integer("lastCheckedAt"),
    lastAppliedAt: integer("lastAppliedAt"),
    lastError: text("lastError"),
    createdAt: createdAtColumn(),
    updatedAt: createdAtColumn("updatedAt"),
  },
  (table) => [
    uniqueIndex("services_server_type_identifier_uq").on(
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
    id: primaryId(),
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
    index("service_checks_service_checked_idx").on(table.serviceId, desc(table.checkedAt)),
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
    id: primaryId(),
    kind: text("kind").notNull(),
    serverId: text("serverId")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    serviceId: text("serviceId").references(() => services.id, { onDelete: "set null" }),
    batchId: text("batchId"),
    status: text("status").notNull().default("queued"),
    createdAt: createdAtColumn(),
    startedAt: integer("startedAt"),
    finishedAt: integer("finishedAt"),
    exitCode: integer("exitCode"),
    errorCode: text("errorCode"),
    errorMessage: text("errorMessage"),
    logBytes: integer("logBytes").notNull().default(0),
    createdBy: text("createdBy").notNull().default("user"),
  },
  (table) => [
    index("jobs_status_created_idx").on(table.status, table.createdAt),
    index("jobs_server_created_idx").on(table.serverId, desc(table.createdAt)),
    index("jobs_service_created_idx").on(table.serviceId, desc(table.createdAt)),
    index("jobs_batch_idx").on(table.batchId),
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
    createdAt: createdAtColumn(),
  },
  (table) => [primaryKey({ columns: [table.jobId, table.seq] })],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updatedAt")
    .notNull()
    .$defaultFn(() => Date.now()),
});

export type ServerRow = typeof servers.$inferSelect;
export type ServiceRow = typeof services.$inferSelect;
export type ServiceCheckRow = typeof serviceChecks.$inferSelect;
export type PackageUpdateRow = typeof packageUpdates.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
export type JobLogRow = typeof jobLogs.$inferSelect;
export type SettingRow = typeof settings.$inferSelect;

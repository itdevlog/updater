import { isAbsolute } from "node:path";

import { UpdaterError } from "@/lib/errors";

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * Environment values accepted by `loadEnv`. Deliberately broader than
 * `NodeJS.ProcessEnv` so tests and callers can pass partial objects.
 */
export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface AppEnv {
  adminPassword: string;
  sessionSecret: string;
  databasePath: string;
  keysDir: string;
  timezone: string;
  cookieSecure: boolean;
  port: number;
  logLevel: LogLevel;
  migrationsDir: string;
}

const DEFAULTS = {
  databasePath: "/app/data/updater.db",
  keysDir: "/app/keys",
  timezone: "UTC",
  cookieSecure: "true",
  port: "3000",
  logLevel: "info",
  migrationsDir: "/app/drizzle",
} as const;

function fail(message: string): never {
  throw new UpdaterError("CONFIG_INVALID", message);
}

function readOptional(source: EnvSource, key: string): string | undefined {
  const value = source[key];
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function readSecret(source: EnvSource, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function requireSecret(source: EnvSource, key: string): string {
  const value = readSecret(source, key);
  if (value === undefined) {
    fail(`${key} is required`);
  }
  return value;
}

function parseAbsolutePath(source: EnvSource, key: string, fallback: string): string {
  const value = readOptional(source, key) ?? fallback;
  if (!isAbsolute(value) || value.includes("\0")) {
    fail(`${key} must be an absolute path`);
  }
  return value;
}

function parseCookieSecure(source: EnvSource): boolean {
  const value = readOptional(source, "COOKIE_SECURE") ?? DEFAULTS.cookieSecure;
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  return fail(`COOKIE_SECURE must be "true" or "false"`);
}

function parsePort(source: EnvSource): number {
  const value = readOptional(source, "PORT") ?? DEFAULTS.port;
  if (!/^\d+$/.test(value)) {
    fail("PORT must be an integer between 1 and 65535");
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail("PORT must be an integer between 1 and 65535");
  }
  return port;
}

function parseLogLevel(source: EnvSource): LogLevel {
  const value = readOptional(source, "LOG_LEVEL") ?? DEFAULTS.logLevel;
  if (!(LOG_LEVELS as readonly string[]).includes(value)) {
    fail(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(", ")}`);
  }
  return value as LogLevel;
}

function parseTimezone(source: EnvSource): string {
  const value = readOptional(source, "TIMEZONE") ?? DEFAULTS.timezone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch {
    fail(`TIMEZONE must be a valid IANA timezone, got "${value}"`);
  }
  return value;
}

export function loadEnv(source: EnvSource = process.env): AppEnv {
  const adminPassword = requireSecret(source, "ADMIN_PASSWORD");
  if (adminPassword.length < 12) {
    fail("ADMIN_PASSWORD must be at least 12 characters");
  }

  const sessionSecret = requireSecret(source, "SESSION_SECRET");
  if (sessionSecret.length < 32) {
    fail("SESSION_SECRET must be at least 32 characters");
  }

  return {
    adminPassword,
    sessionSecret,
    databasePath: parseAbsolutePath(source, "DATABASE_PATH", DEFAULTS.databasePath),
    keysDir: parseAbsolutePath(source, "KEYS_DIR", DEFAULTS.keysDir),
    timezone: parseTimezone(source),
    cookieSecure: parseCookieSecure(source),
    port: parsePort(source),
    logLevel: parseLogLevel(source),
    migrationsDir: parseAbsolutePath(source, "MIGRATIONS_DIR", DEFAULTS.migrationsDir),
  };
}

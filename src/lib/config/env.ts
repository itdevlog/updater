import { assertSafeAbsolutePath } from "@/lib/domain/command";
import { UpdaterError } from "@/lib/errors";

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface AppEnv {
  adminPassword: string;
  sessionSecret: string;
  /** AES-256-GCM key material for SSH passphrases; falls back to sessionSecret. */
  keyEncryptionSecret: string;
  databasePath: string;
  keysDir: string;
  timezone: string;
  cookieSecure: boolean;
  /** Only enable when the app is reachable exclusively through a trusted reverse proxy. */
  trustProxy: boolean;
  port: number;
  logLevel: LogLevel;
  migrationsDir: string;
}

export type EnvSource = Record<string, string | undefined>;

export function loadEnv(source: EnvSource = process.env): AppEnv {
  const adminPassword = required(source, "ADMIN_PASSWORD", 12);
  const sessionSecret = required(source, "SESSION_SECRET", 32);

  return {
    adminPassword,
    sessionSecret,
    keyEncryptionSecret: keyEncryptionSecret(source) ?? sessionSecret,
    databasePath: assertSafeAbsolutePath(
      source.DATABASE_PATH ?? "/app/data/updater.db",
      "DATABASE_PATH",
    ),
    keysDir: assertSafeAbsolutePath(source.KEYS_DIR ?? "/app/keys", "KEYS_DIR"),
    timezone: parseTimezone(source.TZ),
    cookieSecure: parseBoolean(source.COOKIE_SECURE, "COOKIE_SECURE", true),
    trustProxy: parseBoolean(source.TRUST_PROXY, "TRUST_PROXY", false),
    port: parsePort(source.PORT),
    logLevel: parseLogLevel(source.LOG_LEVEL),
    migrationsDir: assertSafeAbsolutePath(
      source.MIGRATIONS_DIR ?? "/app/drizzle",
      "MIGRATIONS_DIR",
    ),
  };
}

function required(source: EnvSource, name: string, minimumLength: number): string {
  const value = source[name];

  if (value === undefined || value.length === 0) {
    throw configError(`${name} is required`);
  }
  if (value.length < minimumLength) {
    throw configError(`${name} must be at least ${minimumLength} characters`);
  }

  return value;
}

/**
 * Optional dedicated secret for SSH passphrase encryption. An empty value is
 * treated as absent so the documented `SESSION_SECRET` fallback still applies
 * when Compose forwards an empty `.env` entry.
 */
function keyEncryptionSecret(source: EnvSource): string | undefined {
  const value = source.KEY_ENCRYPTION_SECRET;

  if (value === undefined || value.length === 0) {
    return undefined;
  }
  if (value.length < 32) {
    throw configError("KEY_ENCRYPTION_SECRET must be at least 32 characters");
  }

  return value;
}

function parseBoolean(value: string | undefined, name: string, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }

  throw configError(`${name} must be exactly "true" or "false"`);
}

function parsePort(value: string | undefined): number {
  if (value === undefined) {
    return 3000;
  }
  if (!/^\d+$/.test(value)) {
    throw configError("PORT must be an integer between 1 and 65535");
  }

  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw configError("PORT must be an integer between 1 and 65535");
  }

  return port;
}

function parseLogLevel(value: string | undefined): LogLevel {
  const level = value ?? "info";

  if (!(LOG_LEVELS as readonly string[]).includes(level)) {
    throw configError(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(", ")}`);
  }

  return level as LogLevel;
}

function parseTimezone(value: string | undefined): string {
  const timezone = value ?? "UTC";

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw configError(`TZ must be a valid IANA timezone, received "${timezone}"`);
  }

  return timezone;
}

function configError(message: string): UpdaterError {
  return new UpdaterError("CONFIG_INVALID", message);
}

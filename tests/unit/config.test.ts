import { describe, expect, it } from "vitest";
import { loadEnv } from "@/lib/config/env";

const VALID = {
  ADMIN_PASSWORD: "123456789012",
  SESSION_SECRET: "s".repeat(32),
};

describe("loadEnv", () => {
  it("requires ADMIN_PASSWORD of at least 12 characters", () => {
    expect(() => loadEnv({ SESSION_SECRET: "s".repeat(32) })).toThrow(/ADMIN_PASSWORD/);
    expect(() => loadEnv({ ADMIN_PASSWORD: "short", SESSION_SECRET: "s".repeat(32) })).toThrow(
      /12/,
    );
  });

  it("defaults and parses flags", () => {
    const env = loadEnv({
      ADMIN_PASSWORD: "123456789012",
      SESSION_SECRET: "s".repeat(32),
      COOKIE_SECURE: "false",
    });
    expect(env.cookieSecure).toBe(false);
    expect(env.port).toBe(3000);
    expect(env.databasePath).toBe("/app/data/updater.db");
  });

  it("defaults paths, timezone, log level, and never trusts a proxy", () => {
    const env = loadEnv(VALID);
    expect(env.keysDir).toBe("/app/keys");
    expect(env.migrationsDir).toBe("/app/drizzle");
    expect(env.timezone).toBe("UTC");
    expect(env.logLevel).toBe("info");
    expect(env.cookieSecure).toBe(true);
    expect(env.trustProxy).toBe(false);
  });

  it("requires SESSION_SECRET of at least 32 characters", () => {
    expect(() => loadEnv({ ADMIN_PASSWORD: "123456789012" })).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv({ ...VALID, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET/);
  });

  it("requires absolute, normalized paths", () => {
    expect(() => loadEnv({ ...VALID, DATABASE_PATH: "data/updater.db" })).toThrow(/DATABASE_PATH/);
    expect(() => loadEnv({ ...VALID, KEYS_DIR: "/app/../keys" })).toThrow(/KEYS_DIR/);
    expect(() => loadEnv({ ...VALID, MIGRATIONS_DIR: "drizzle" })).toThrow(/MIGRATIONS_DIR/);
  });

  it("parses COOKIE_SECURE strictly as true or false", () => {
    expect(loadEnv({ ...VALID, COOKIE_SECURE: "true" }).cookieSecure).toBe(true);
    expect(() => loadEnv({ ...VALID, COOKIE_SECURE: "1" })).toThrow(/COOKIE_SECURE/);
    expect(() => loadEnv({ ...VALID, COOKIE_SECURE: "yes" })).toThrow(/COOKIE_SECURE/);
  });

  it("accepts only PORT values in the range 1-65535", () => {
    expect(loadEnv({ ...VALID, PORT: "8080" }).port).toBe(8080);
    expect(() => loadEnv({ ...VALID, PORT: "0" })).toThrow(/PORT/);
    expect(() => loadEnv({ ...VALID, PORT: "65536" })).toThrow(/PORT/);
    expect(() => loadEnv({ ...VALID, PORT: "abc" })).toThrow(/PORT/);
  });

  it("accepts only pino log levels", () => {
    expect(loadEnv({ ...VALID, LOG_LEVEL: "debug" }).logLevel).toBe("debug");
    expect(() => loadEnv({ ...VALID, LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
  });

  it("rejects an invalid timezone", () => {
    expect(() => loadEnv({ ...VALID, TZ: "Mars/Olympus" })).toThrow(/TZ/);
  });
});

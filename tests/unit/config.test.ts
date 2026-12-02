import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv } from "@/lib/config/env";

const VALID = {
  ADMIN_PASSWORD: "123456789012",
  SESSION_SECRET: "s".repeat(32),
};

describe("loadEnv", () => {
  it("rejects empty required secrets", () => {
    expect(() => loadEnv({ ADMIN_PASSWORD: "", SESSION_SECRET: "s".repeat(32) })).toThrow(
      /ADMIN_PASSWORD is required/,
    );
    expect(() => loadEnv({ ADMIN_PASSWORD: "123456789012", SESSION_SECRET: "" })).toThrow(
      /SESSION_SECRET is required/,
    );
  });

  it("keeps required example credentials empty so Compose fails closed", () => {
    const example = readFileSync(path.resolve(process.cwd(), ".env.example"), "utf8");

    expect(example).toMatch(/^ADMIN_PASSWORD=\s*$/m);
    expect(example).toMatch(/^SESSION_SECRET=\s*$/m);
    expect(example).not.toContain("change-me-at-least-12-chars");
    expect(example).not.toContain("change-me-to-a-random-32-character-secret");
  });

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

  it("defaults paths, timezone, log level, and proxy trust", () => {
    const env = loadEnv(VALID);
    expect(env.keysDir).toBe("/app/keys");
    expect(env.migrationsDir).toBe("/app/drizzle");
    expect(env.timezone).toBe("UTC");
    expect(env.logLevel).toBe("info");
    expect(env.cookieSecure).toBe(true);
    expect(env.trustProxy).toBe(false);
  });

  it("parses TRUST_PROXY strictly as true or false", () => {
    expect(loadEnv({ ...VALID, TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(loadEnv({ ...VALID, TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(() => loadEnv({ ...VALID, TRUST_PROXY: "1" })).toThrow(/TRUST_PROXY/);
    expect(() => loadEnv({ ...VALID, TRUST_PROXY: "yes" })).toThrow(/TRUST_PROXY/);
  });

  it("requires SESSION_SECRET of at least 32 characters", () => {
    expect(() => loadEnv({ ADMIN_PASSWORD: "123456789012" })).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv({ ...VALID, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET/);
  });

  it("falls back to SESSION_SECRET for key encryption when KEY_ENCRYPTION_SECRET is absent or empty", () => {
    expect(loadEnv(VALID).keyEncryptionSecret).toBe(VALID.SESSION_SECRET);
    expect(loadEnv({ ...VALID, KEY_ENCRYPTION_SECRET: "" }).keyEncryptionSecret).toBe(
      VALID.SESSION_SECRET,
    );
  });

  it("accepts a dedicated KEY_ENCRYPTION_SECRET of at least 32 characters", () => {
    const secret = "k".repeat(32);

    expect(loadEnv({ ...VALID, KEY_ENCRYPTION_SECRET: secret }).keyEncryptionSecret).toBe(secret);
    expect(() => loadEnv({ ...VALID, KEY_ENCRYPTION_SECRET: "short" })).toThrow(
      /KEY_ENCRYPTION_SECRET/,
    );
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

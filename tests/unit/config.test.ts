import { describe, expect, it } from "vitest";

import { loadEnv } from "@/lib/config/env";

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
});

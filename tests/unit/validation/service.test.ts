import { describe, expect, it } from "vitest";

import { parseServiceConfig, serviceConfigSchema } from "@/lib/domain/service-config";
import {
  bulkActionSchema,
  serviceNameSchema,
  servicePatchSchema,
  serviceStateSchema,
} from "@/lib/validation/service";

describe("service config validation", () => {
  it("rejects a git repository path that is not absolute", () => {
    expect(serviceConfigSchema("git").safeParse({ repoPath: "relative" }).success).toBe(false);
    expect(serviceConfigSchema("git").safeParse({ repoPath: "/srv/app" }).success).toBe(true);
  });

  it("rejects compose paths that are relative or traverse upwards", () => {
    const valid = {
      projectName: "shop",
      configFiles: ["/srv/shop/compose.yaml"],
      workdir: "/srv/shop",
      buildServices: [],
    };

    expect(serviceConfigSchema("compose").safeParse(valid).success).toBe(true);
    expect(
      serviceConfigSchema("compose").safeParse({ ...valid, configFiles: ["compose.yaml"] }).success,
    ).toBe(false);
    expect(
      serviceConfigSchema("compose").safeParse({
        ...valid,
        configFiles: ["/srv/../etc/compose.yaml"],
      }).success,
    ).toBe(false);
    expect(serviceConfigSchema("compose").safeParse({ ...valid, workdir: "shop" }).success).toBe(
      false,
    );
  });

  it("rejects empty identifiers for systemd and containers", () => {
    expect(serviceConfigSchema("systemd").safeParse({ unit: "" }).success).toBe(false);
    expect(
      serviceConfigSchema("container").safeParse({ containerName: "web", image: "" }).success,
    ).toBe(false);
  });

  it("applies existing defaults when a config is parsed", () => {
    expect(parseServiceConfig("git", { repoPath: "/srv/app" })).toMatchObject({
      repoPath: "/srv/app",
      branch: null,
      restartKind: null,
    });
  });
});

describe("service name and patch schemas", () => {
  it("trims and limits service names", () => {
    expect(serviceNameSchema.safeParse("  api  ").success).toBe(true);
    expect(serviceNameSchema.safeParse("").success).toBe(false);
    expect(serviceNameSchema.safeParse("   ").success).toBe(false);
    expect(serviceNameSchema.safeParse("x".repeat(100)).success).toBe(true);
    expect(serviceNameSchema.safeParse("x".repeat(101)).success).toBe(false);
  });

  it("accepts a name, a config or both but nothing else", () => {
    expect(servicePatchSchema.safeParse({ name: "renamed" }).success).toBe(true);
    expect(servicePatchSchema.safeParse({ config: { repoPath: "/srv/app" } }).success).toBe(true);
    expect(servicePatchSchema.safeParse({ name: "renamed", config: {} }).success).toBe(true);
    expect(servicePatchSchema.safeParse({}).success).toBe(false);
    expect(servicePatchSchema.safeParse({ name: "renamed", state: "enabled" }).success).toBe(false);
  });

  it("does not validate config shape without the service type", () => {
    // The route validates through serviceConfigSchema(type); the body only
    // guarantees that whatever config is sent is preserved for validation.
    expect(servicePatchSchema.safeParse({ config: { repoPath: "relative" } }).success).toBe(true);
  });
});

describe("service state schema", () => {
  it("allows only administrator-owned states", () => {
    for (const state of ["enabled", "disabled", "ignored"] as const) {
      expect(serviceStateSchema.safeParse({ state }).success, state).toBe(true);
    }

    for (const state of ["discovered", "missing", "unknown"]) {
      expect(serviceStateSchema.safeParse({ state }).success, state).toBe(false);
    }
  });
});

describe("bulk action schema", () => {
  it("accepts check and apply for up to 100 ids", () => {
    expect(bulkActionSchema.safeParse({ action: "check", ids: ["a", "b"] }).success).toBe(true);
    expect(
      bulkActionSchema.safeParse({
        action: "apply",
        ids: Array.from({ length: 100 }, (_, index) => `service-${index}`),
      }).success,
    ).toBe(true);
  });

  it("rejects empty ids, more than 100 ids and unknown actions", () => {
    expect(bulkActionSchema.safeParse({ action: "check", ids: [] }).success).toBe(false);
    expect(
      bulkActionSchema.safeParse({
        action: "check",
        ids: Array.from({ length: 101 }, (_, index) => `service-${index}`),
      }).success,
    ).toBe(false);
    expect(bulkActionSchema.safeParse({ action: "scan", ids: ["a"] }).success).toBe(false);
    expect(bulkActionSchema.safeParse({ action: "check", ids: [""] }).success).toBe(false);
  });

  it("rejects unknown body fields", () => {
    expect(bulkActionSchema.safeParse({ action: "check", ids: ["a"], force: true }).success).toBe(
      false,
    );
  });
});

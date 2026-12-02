import { describe, expect, it } from "vitest";
import {
  BULK_MAX_IDS,
  bulkServiceSchema,
  serviceApplySchema,
  serviceConfigSchema,
  servicePatchSchema,
  serviceStateSchema,
  unsavedServicePreviewSchema,
} from "@/lib/validation/service";

const HASH = "a".repeat(64);

const GIT = {
  repoPath: "/srv/repo",
  branch: "main",
  remote: "origin",
  buildCommand: "npm run build",
  restartCommand: "sudo -n systemctl restart 'api.service'",
  restartKind: "systemd",
  systemdUnit: "api.service",
  composeProject: null,
};

const COMPOSE = {
  projectName: "web",
  configFiles: ["/srv/web/compose.yml"],
  workdir: "/srv/web",
  buildServices: ["api"],
};

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `service-${index}`);
}

describe("serviceConfigSchema", () => {
  it("rejects a relative git repository path", () => {
    expect(serviceConfigSchema("git").safeParse({ repoPath: "relative" }).success).toBe(false);
    expect(serviceConfigSchema("git").safeParse(GIT).success).toBe(true);
  });

  it("validates every service type independently", () => {
    expect(serviceConfigSchema("compose").safeParse(COMPOSE).success).toBe(true);
    expect(
      serviceConfigSchema("compose").safeParse({ ...COMPOSE, workdir: "relative" }).success,
    ).toBe(false);
    expect(serviceConfigSchema("compose").safeParse({ ...COMPOSE, configFiles: [] }).success).toBe(
      false,
    );

    expect(
      serviceConfigSchema("systemd").safeParse({
        unit: "api.service",
        repoPath: null,
        updateCommand: null,
      }).success,
    ).toBe(true);
    expect(
      serviceConfigSchema("systemd").safeParse({ unit: "", repoPath: null, updateCommand: null })
        .success,
    ).toBe(false);

    expect(
      serviceConfigSchema("container").safeParse({ containerName: "web", image: "nginx:latest" })
        .success,
    ).toBe(true);
    expect(
      serviceConfigSchema("container").safeParse({ containerName: "", image: "nginx:latest" })
        .success,
    ).toBe(false);
  });

  it("rejects unknown fields in a stored type config", () => {
    expect(serviceConfigSchema("git").safeParse({ ...GIT, extra: true }).success).toBe(false);
  });
});

describe("servicePatchSchema", () => {
  it("accepts a name, a generic config object, or both", () => {
    expect(servicePatchSchema.safeParse({ name: "renamed" }).success).toBe(true);
    expect(servicePatchSchema.safeParse({ config: GIT }).success).toBe(true);
    expect(servicePatchSchema.safeParse({ name: "renamed", config: COMPOSE }).success).toBe(true);
  });

  it("requires at least one editable field", () => {
    expect(servicePatchSchema.safeParse({}).success).toBe(false);
  });

  it("rejects empty names, control characters, unknown fields and non-object configs", () => {
    expect(servicePatchSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(servicePatchSchema.safeParse({ name: "bad\nname" }).success).toBe(false);
    expect(servicePatchSchema.safeParse({ name: "x", extra: true }).success).toBe(false);
    expect(servicePatchSchema.safeParse({ config: "not-an-object" }).success).toBe(false);
    expect(servicePatchSchema.safeParse({ config: [] }).success).toBe(false);
  });
});

describe("serviceStateSchema", () => {
  it("accepts user-managed states and rejects discovery-only missing", () => {
    for (const state of ["discovered", "enabled", "disabled", "ignored"]) {
      expect(serviceStateSchema.safeParse({ state }).success).toBe(true);
    }
    expect(serviceStateSchema.safeParse({ state: "missing" }).success).toBe(false);
    expect(serviceStateSchema.safeParse({ state: "bogus" }).success).toBe(false);
    expect(serviceStateSchema.safeParse({ state: "enabled", extra: true }).success).toBe(false);
  });
});

describe("existing preview and apply schemas", () => {
  it("still accept the documented unsaved preview and apply payloads", () => {
    expect(unsavedServicePreviewSchema.safeParse({ serviceId: "svc-1", config: GIT }).success).toBe(
      true,
    );
    expect(
      serviceApplySchema.safeParse({ serviceUpdatedAt: 1_000, commandPlanHash: HASH }).success,
    ).toBe(true);
    expect(
      serviceApplySchema.safeParse({ serviceUpdatedAt: -1, commandPlanHash: HASH }).success,
    ).toBe(false);
  });
});

describe("bulkServiceSchema", () => {
  it("accepts check batches up to the 100-id limit", () => {
    expect(BULK_MAX_IDS).toBe(100);
    expect(bulkServiceSchema.safeParse({ action: "check", ids: ids(100) }).success).toBe(true);
    expect(bulkServiceSchema.safeParse({ action: "check", ids: ids(101) }).success).toBe(false);
    expect(bulkServiceSchema.safeParse({ action: "check", ids: [] }).success).toBe(false);
  });

  it("requires unique request and confirmation ids", () => {
    expect(bulkServiceSchema.safeParse({ action: "check", ids: ["a", "a"] }).success).toBe(false);
    expect(
      bulkServiceSchema.safeParse({
        action: "apply",
        ids: ["a"],
        confirmations: [
          { id: "a", serviceUpdatedAt: 1, commandPlanHash: HASH },
          { id: "a", serviceUpdatedAt: 1, commandPlanHash: HASH },
        ],
      }).success,
    ).toBe(false);
    expect(
      bulkServiceSchema.safeParse({
        action: "apply",
        ids: ["a"],
        confirmations: [{ id: "other", serviceUpdatedAt: 1, commandPlanHash: HASH }],
      }).success,
    ).toBe(false);
  });

  it("accepts apply requests with or without confirmations for per-item handling", () => {
    expect(bulkServiceSchema.safeParse({ action: "apply", ids: ["a"] }).success).toBe(true);
    expect(
      bulkServiceSchema.safeParse({
        action: "apply",
        ids: ["a"],
        confirmations: [{ id: "a", serviceUpdatedAt: 1, commandPlanHash: HASH }],
      }).success,
    ).toBe(true);
  });

  it("rejects bad hashes, negative versions and unknown fields", () => {
    const confirmation = { id: "a", serviceUpdatedAt: 1, commandPlanHash: HASH };
    expect(
      bulkServiceSchema.safeParse({
        action: "apply",
        ids: ["a"],
        confirmations: [{ ...confirmation, commandPlanHash: "not-a-hash" }],
      }).success,
    ).toBe(false);
    expect(
      bulkServiceSchema.safeParse({
        action: "apply",
        ids: ["a"],
        confirmations: [{ ...confirmation, serviceUpdatedAt: -1 }],
      }).success,
    ).toBe(false);
    expect(bulkServiceSchema.safeParse({ action: "check", ids: ["a"], extra: true }).success).toBe(
      false,
    );
    expect(bulkServiceSchema.safeParse({ action: "delete", ids: ["a"] }).success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { hydrateService } from "@/lib/domain/service";
import { parseServiceConfig, serviceConfigSchema } from "@/lib/domain/service-config";
import type { ServiceRow } from "@/lib/db/schema";

const composeConfig = {
  projectName: "demo",
  configFiles: ["/srv/demo/compose.yml"],
  workdir: "/srv/demo",
  buildServices: ["api"],
};

function serviceRow(overrides: Partial<ServiceRow> = {}): ServiceRow {
  return {
    id: "service-id",
    serverId: "server-id",
    type: "compose",
    name: "demo",
    identifier: "demo",
    path: "/srv/demo",
    config: JSON.stringify(composeConfig),
    state: "discovered",
    status: "unknown",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    lastCheckedAt: null,
    lastAppliedAt: null,
    lastError: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("service configuration", () => {
  it("parses and normalizes compose configuration", () => {
    expect(parseServiceConfig("compose", composeConfig)).toEqual(composeConfig);
    expect(serviceConfigSchema("compose").parse(composeConfig)).toEqual(composeConfig);
  });

  it("defaults optional compose build services to an empty list", () => {
    expect(
      parseServiceConfig("compose", {
        projectName: "demo",
        configFiles: ["/srv/demo/compose.yml"],
        workdir: "/srv/demo",
      }),
    ).toEqual({ ...composeConfig, buildServices: [] });
  });

  it("parses git, systemd and container configuration", () => {
    expect(parseServiceConfig("git", { repoPath: "/srv/app" })).toEqual({
      repoPath: "/srv/app",
      branch: null,
      remote: null,
      buildCommand: null,
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    });

    expect(parseServiceConfig("systemd", { unit: "demo.service" })).toEqual({
      unit: "demo.service",
      repoPath: null,
      updateCommand: null,
    });

    expect(
      parseServiceConfig("container", { containerName: "demo", image: "ghcr.io/acme/demo:1" }),
    ).toEqual({ containerName: "demo", image: "ghcr.io/acme/demo:1" });
  });

  it("rejects relative and traversing paths with CONFIG_INVALID", () => {
    const invalidCompose = [
      { ...composeConfig, workdir: "relative" },
      { ...composeConfig, configFiles: ["relative.yml"] },
      { ...composeConfig, configFiles: ["/srv/../etc/compose.yml"] },
      { ...composeConfig, configFiles: [] },
      { ...composeConfig, workdir: "/srv/demo\0" },
    ];

    for (const config of invalidCompose) {
      expect(() => parseServiceConfig("compose", config)).toThrow(/CONFIG_INVALID/);
    }

    expect(() => parseServiceConfig("git", { repoPath: "relative" })).toThrow(/CONFIG_INVALID/);
    expect(() => parseServiceConfig("systemd", { unit: "" })).toThrow(/CONFIG_INVALID/);
    expect(() => parseServiceConfig("systemd", { unit: "   " })).toThrow(/CONFIG_INVALID/);
    expect(() => parseServiceConfig("container", { containerName: "demo", image: "" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() => parseServiceConfig("container", { containerName: "", image: "demo:1" })).toThrow(
      /CONFIG_INVALID/,
    );
  });

  it("rejects unknown service types", () => {
    expect(() => parseServiceConfig("unknown" as never, {})).toThrow(/CONFIG_INVALID/);
  });
});

describe("hydrateService", () => {
  it("parses the stored config for the row type", () => {
    const service = hydrateService(serviceRow());

    expect(service.type).toBe("compose");
    if (service.type !== "compose") {
      throw new Error("expected compose service");
    }
    expect(service.config).toEqual(composeConfig);
    expect(service.state).toBe("discovered");
  });

  it("throws CONFIG_INVALID when stored config does not match the type", () => {
    expect(() =>
      hydrateService(serviceRow({ config: JSON.stringify({ repoPath: "/srv/app" }) })),
    ).toThrow(/CONFIG_INVALID/);
    expect(() => hydrateService(serviceRow({ config: "not-json" }))).toThrow(/CONFIG_INVALID/);
  });
});

describe("assertSafeAbsolutePath", () => {
  it("accepts normalized absolute paths", () => {
    expect(assertSafeAbsolutePath("/srv/demo", "workdir")).toBe("/srv/demo");
    expect(assertSafeAbsolutePath("/", "workdir")).toBe("/");
  });

  it("rejects relative, NUL-containing and non-normalized paths", () => {
    expect(() => assertSafeAbsolutePath("srv/demo", "workdir")).toThrow(/absolute/i);
    expect(() => assertSafeAbsolutePath("/srv/\0demo", "workdir")).toThrow(/NUL/i);
    expect(() => assertSafeAbsolutePath("/srv/../etc", "workdir")).toThrow(/\.\./);
    expect(() => assertSafeAbsolutePath("/srv/./demo", "workdir")).toThrow(/normalized/i);
    expect(() => assertSafeAbsolutePath("/srv//demo", "workdir")).toThrow(/normalized/i);
    expect(() => assertSafeAbsolutePath("", "workdir")).toThrow();
    expect(() => assertSafeAbsolutePath("  ", "workdir")).toThrow();
  });
});

describe("shellQuote", () => {
  it("wraps plain values in single quotes", () => {
    expect(shellQuote("simple")).toBe("'simple'");
    expect(shellQuote("/srv/demo")).toBe("'/srv/demo'");
    expect(shellQuote("with space")).toBe("'with space'");
  });

  it("escapes embedded single quotes for POSIX shells", () => {
    expect(shellQuote("a'b;$(id)")).toBe("'a'\\''b;$(id)'");
  });

  it("renders an empty string as a quoted empty argument", () => {
    expect(shellQuote("")).toBe("''");
  });

  it("preserves newlines inside the quoted value", () => {
    expect(shellQuote("line1\nline2")).toBe("'line1\nline2'");
  });
});

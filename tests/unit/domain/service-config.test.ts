import { describe, expect, it } from "vitest";
import {
  parseServiceConfig,
  serviceConfigSchema,
  type ComposeConfig,
  type ContainerConfig,
  type GitConfig,
  type SystemdConfig,
} from "@/lib/domain/service-config";
import type { ServiceType } from "@/lib/domain/types";
import { UpdaterError } from "@/lib/errors";

const COMPOSE: ComposeConfig = {
  projectName: "demo",
  configFiles: ["/srv/demo/compose.yml", "/srv/demo/compose.override.yml"],
  workdir: "/srv/demo",
  buildServices: ["api"],
};

const GIT: GitConfig = {
  repoPath: "/srv/repo",
  branch: "main",
  remote: "origin",
  buildCommand: "npm ci && npm run build",
  restartCommand: "sudo -n systemctl restart app.service",
  restartKind: "systemd",
  systemdUnit: "app.service",
  composeProject: null,
};

const SYSTEMD: SystemdConfig = {
  unit: "app.service",
  repoPath: null,
  updateCommand: null,
};

const CONTAINER: ContainerConfig = {
  containerName: "api",
  image: "ghcr.io/example/api:latest",
};

describe("parseServiceConfig", () => {
  it("parses each service type with its own schema", () => {
    expect(parseServiceConfig("compose", COMPOSE)).toEqual(COMPOSE);
    expect(parseServiceConfig("git", GIT)).toEqual(GIT);
    expect(parseServiceConfig("systemd", SYSTEMD)).toEqual(SYSTEMD);
    expect(parseServiceConfig("container", CONTAINER)).toEqual(CONTAINER);
  });

  it("rejects a relative compose workdir with CONFIG_INVALID", () => {
    expect(() => parseServiceConfig("compose", { workdir: "relative" })).toThrow(/CONFIG_INVALID/);
  });

  it("requires at least one absolute compose config file", () => {
    expect(() => parseServiceConfig("compose", { ...COMPOSE, configFiles: [] })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() =>
      parseServiceConfig("compose", { ...COMPOSE, configFiles: ["/srv/demo/../escape.yml"] }),
    ).toThrow(/CONFIG_INVALID/);
    expect(() =>
      parseServiceConfig("compose", { ...COMPOSE, configFiles: ["relative.yml"] }),
    ).toThrow(/CONFIG_INVALID/);
  });

  it("rejects unsafe compose paths and empty project names", () => {
    expect(() => parseServiceConfig("compose", { ...COMPOSE, workdir: "/srv/../etc" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() => parseServiceConfig("compose", { ...COMPOSE, workdir: "/srv/app\0evil" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() => parseServiceConfig("compose", { ...COMPOSE, projectName: "" })).toThrow(
      /CONFIG_INVALID/,
    );
  });

  it("validates the git repo path and nullable fields", () => {
    expect(() => parseServiceConfig("git", { ...GIT, repoPath: "srv/repo" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() => parseServiceConfig("git", { ...GIT, repoPath: "/srv/../repo" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() => parseServiceConfig("git", { ...GIT, restartKind: "docker" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(
      parseServiceConfig("git", {
        ...GIT,
        branch: null,
        remote: null,
        buildCommand: null,
        restartCommand: null,
        restartKind: null,
        systemdUnit: null,
        composeProject: null,
      }),
    ).toMatchObject({ repoPath: "/srv/repo", restartKind: null });
  });

  it("requires a systemd unit and validates an optional repo path", () => {
    expect(() => parseServiceConfig("systemd", { ...SYSTEMD, unit: "" })).toThrow(/CONFIG_INVALID/);
    expect(() => parseServiceConfig("systemd", { ...SYSTEMD, repoPath: "relative" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(parseServiceConfig("systemd", { ...SYSTEMD, repoPath: "/srv/app" }).repoPath).toBe(
      "/srv/app",
    );
  });

  it("accepts and trims optional standalone version commands", () => {
    const parsed = parseServiceConfig("systemd", {
      ...SYSTEMD,
      versionCommand: "  /opt/app/app --version  ",
      latestVersionCommand: "  cat /opt/app/latest  ",
    });

    expect(parsed).toMatchObject({
      versionCommand: "/opt/app/app --version",
      latestVersionCommand: "cat /opt/app/latest",
    });
    expect(
      parseServiceConfig("systemd", {
        ...SYSTEMD,
        versionCommand: null,
        latestVersionCommand: null,
      }),
    ).toMatchObject({ versionCommand: null, latestVersionCommand: null });
  });

  it("rejects unsafe standalone version commands", () => {
    for (const value of ["", "   ", "echo\u0000bad", "line\nbreak", "x".repeat(2049)]) {
      expect(() => parseServiceConfig("systemd", { ...SYSTEMD, versionCommand: value })).toThrow(
        /CONFIG_INVALID/,
      );
      expect(() =>
        parseServiceConfig("systemd", { ...SYSTEMD, latestVersionCommand: value }),
      ).toThrow(/CONFIG_INVALID/);
    }
  });

  it("requires both container fields", () => {
    expect(() => parseServiceConfig("container", { ...CONTAINER, containerName: "" })).toThrow(
      /CONFIG_INVALID/,
    );
    expect(() => parseServiceConfig("container", { ...CONTAINER, image: "" })).toThrow(
      /CONFIG_INVALID/,
    );
  });

  it("rejects an unknown service type", () => {
    expect(() => parseServiceConfig("bogus" as ServiceType, {})).toThrow(/CONFIG_INVALID/);
  });

  it("wraps schema failures in UpdaterError with CONFIG_INVALID", () => {
    try {
      parseServiceConfig("compose", { workdir: "relative" });
    } catch (error) {
      expect(error).toBeInstanceOf(UpdaterError);
      expect((error as UpdaterError).code).toBe("CONFIG_INVALID");
      return;
    }

    throw new Error("Expected CONFIG_INVALID");
  });
});

describe("serviceConfigSchema", () => {
  it("returns the schema for the requested type", () => {
    expect(serviceConfigSchema("compose").safeParse(COMPOSE).success).toBe(true);
    expect(serviceConfigSchema("git").safeParse(GIT).success).toBe(true);
    expect(serviceConfigSchema("systemd").safeParse(SYSTEMD).success).toBe(true);
    expect(serviceConfigSchema("container").safeParse(CONTAINER).success).toBe(true);
    expect(serviceConfigSchema("git").safeParse(COMPOSE).success).toBe(false);
  });

  it("does not mutate the parsed input", () => {
    const input = structuredClone(COMPOSE);

    const parsed = parseServiceConfig("compose", input);
    parsed.configFiles.push("/srv/demo/extra.yml");

    expect(input.configFiles).toEqual(["/srv/demo/compose.yml", "/srv/demo/compose.override.yml"]);
  });
});

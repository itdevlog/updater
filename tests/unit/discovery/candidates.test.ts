import { describe, expect, it } from "vitest";

import {
  buildCandidates,
  type ComposeCandidateInput,
  type GitCandidateInput,
} from "@/lib/discovery/candidates";
import type { ContainerInfo, SystemdUnitInfo } from "@/lib/discovery/types";
import type { GitConfig } from "@/lib/domain/service-config";

function composeAt(
  path: string,
  overrides: Partial<ComposeCandidateInput> = {},
): ComposeCandidateInput {
  return {
    name: "app",
    workdir: path,
    configFiles: [`${path}/compose.yml`],
    services: [
      { name: "web", image: "ghcr.io/example/app:latest", build: true },
      { name: "db", image: "postgres:16", build: false },
    ],
    ...overrides,
  };
}

function repoAt(path: string, config?: GitConfig): GitCandidateInput {
  return {
    repo: {
      path,
      branch: "main",
      remote: "git@example.com:example/app.git",
      head: "abc123",
      upstream: "origin/main",
    },
    config,
  };
}

function gitConfigAt(path: string, overrides: Partial<GitConfig> = {}): GitConfig {
  return {
    repoPath: path,
    branch: "main",
    remote: "git@example.com:example/app.git",
    buildCommand: "make build",
    restartCommand: "sudo -n systemctl restart 'app.service'",
    restartKind: "systemd",
    systemdUnit: "app.service",
    composeProject: null,
    ...overrides,
  };
}

function unitIn(path: string | null, unit = "app.service"): SystemdUnitInfo {
  return {
    unit,
    load: "loaded",
    active: "active",
    sub: "running",
    description: "Demo app",
    fragmentPath: `/etc/systemd/system/${unit}`,
    workingDirectory: path,
    execStart: "{ path=/usr/bin/app ; argv[]=/usr/bin/app ; ignore_errors=no }",
  };
}

function container(name: string, overrides: Partial<ContainerInfo> = {}): ContainerInfo {
  return {
    id: `id-${name}`,
    name,
    image: `${name}:latest`,
    state: "running",
    status: "Up 2 hours",
    labels: {},
    composeProject: null,
    composeService: null,
    ...overrides,
  };
}

function containerInCompose(): ContainerInfo {
  return container("app-web-1", {
    labels: {
      "com.docker.compose.project": "app",
      "com.docker.compose.service": "web",
    },
    composeProject: "app",
    composeService: "web",
  });
}

describe("buildCandidates", () => {
  it("lets a compose project own its workdir (brief example)", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/app")],
      containers: [containerInCompose()],
      systemd: [unitIn("/srv/app")],
      git: [repoAt("/srv/app")],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].type).toBe("compose");
    if (candidates[0].type !== "compose") {
      throw new Error("expected compose candidate");
    }
    expect(candidates[0].config.buildServices).toEqual(["web"]);
    expect(candidates[0].config.projectName).toBe("app");
  });

  it("attaches a systemd unit inside a git repository as the git restart target", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [unitIn("/srv/api", "api.service")],
      git: [repoAt("/srv/api", gitConfigAt("/srv/api", { systemdUnit: "api.service" }))],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].type).toBe("git");
    if (candidates[0].type !== "git") {
      throw new Error("expected git candidate");
    }
    expect(candidates[0].config.restartKind).toBe("systemd");
    expect(candidates[0].config.systemdUnit).toBe("api.service");
  });

  it("keeps standalone containers and skips compose-labelled containers", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [containerInCompose(), container("postgres")],
      systemd: [],
      git: [],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].type).toBe("container");
    if (candidates[0].type !== "container") {
      throw new Error("expected container candidate");
    }
    expect(candidates[0].identifier).toBe("postgres");
    expect(candidates[0].config).toEqual({ containerName: "postgres", image: "postgres:latest" });
  });

  it("collapses duplicate paths by type priority and duplicate containers by name", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [container("db"), container("db", { id: "other" })],
      systemd: [unitIn("/srv/api", "api.service"), unitIn("/srv/api", "worker.service")],
      git: [repoAt("/srv/api", gitConfigAt("/srv/api")), repoAt("/srv/api")],
    });

    expect(candidates.map((candidate) => candidate.type)).toEqual(["git", "container"]);
    expect(candidates).toHaveLength(2);
  });

  it("drops systemd units with working directories under /usr, /lib or /etc", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [
        unitIn("/usr/lib/app", "usr.service"),
        unitIn("/lib/app", "lib.service"),
        unitIn("/etc/app", "etc.service"),
        unitIn("/srv/app", "app.service"),
      ],
      git: [],
    });

    expect(candidates.map((candidate) => candidate.identifier)).toEqual(["app.service"]);
  });

  it("keeps a directory-derived compose restart project as null", () => {
    const config = gitConfigAt("/srv/api", {
      buildCommand: "docker compose -f '/srv/api/compose.yml' --project-directory '/srv/api' build",
      restartCommand:
        "docker compose -f '/srv/api/compose.yml' --project-directory '/srv/api' up -d",
      restartKind: "compose",
      systemdUnit: null,
      composeProject: null,
    });

    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [],
      git: [repoAt("/srv/api", config)],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].type).toBe("git");
    if (candidates[0].type !== "git") {
      throw new Error("expected git candidate");
    }
    expect(candidates[0].config.composeProject).toBeNull();
    expect(candidates[0].config.restartCommand).not.toContain("-p ");
  });

  it("emits deterministic ordering", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/z", { name: "z" }), composeAt("/srv/a", { name: "a" })],
      containers: [container("b"), container("a")],
      systemd: [unitIn("/opt/b", "b.service"), unitIn("/opt/a", "a.service")],
      git: [
        repoAt("/srv/git-b", gitConfigAt("/srv/git-b")),
        repoAt("/srv/git-a", gitConfigAt("/srv/git-a")),
      ],
    });

    expect(candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`)).toEqual([
      "compose:a",
      "compose:z",
      "git:/srv/git-a",
      "git:/srv/git-b",
      "systemd:a.service",
      "systemd:b.service",
      "container:a",
      "container:b",
    ]);
  });
});

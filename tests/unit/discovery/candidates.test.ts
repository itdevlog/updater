import { describe, expect, it } from "vitest";
import { shellQuote } from "@/lib/domain/command";
import {
  buildCandidates,
  pickSystemdUnitForRepo,
  type ComposeCandidateSource,
  type GitCandidateSource,
  type SystemdCandidateSource,
} from "@/lib/discovery/candidates";
import type { ContainerInfo } from "@/lib/discovery/types";
import { parseServiceConfig } from "@/lib/domain/service-config";
import type { ServiceCandidate } from "@/lib/domain/types";

function composeAt(workdir: string, name = "demo"): ComposeCandidateSource {
  return {
    name,
    status: "running(1)",
    configFiles: [`${workdir}/compose.yml`],
    workdir,
    buildServices: [],
  };
}

function repoAt(repoPath: string): GitCandidateSource {
  return {
    repoPath,
    branch: "main",
    remote: "origin",
    head: "4f3a2b1c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a",
    dirty: false,
  };
}

function unitIn(workingDirectory: string, unit = "demo.service"): SystemdCandidateSource {
  return {
    unit,
    load: "loaded",
    active: "active",
    sub: "running",
    description: "Demo",
    workingDirectory,
  };
}

function torrserverUnit(
  execStart: string,
  user: string | null,
  unit = "torrserver.service",
  workingDirectory: string | null = "/opt/torrserver",
): SystemdCandidateSource {
  return {
    ...unitIn("/opt/torrserver", unit),
    workingDirectory,
    execStart,
    user,
  };
}

function container(name: string, composeProject: string | null = null): ContainerInfo {
  return {
    id: `id-${name}`,
    name,
    image: `${name}:1`,
    state: "running",
    composeProject,
  };
}

function types(candidates: ServiceCandidate[]): string[] {
  return candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`);
}

describe("buildCandidates", () => {
  it("collapses a compose workdir, its git repo, and a systemd unit into one compose candidate", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/app")],
      containers: [container("demo-web-1", "demo")],
      systemd: [unitIn("/srv/app")],
      git: [repoAt("/srv/app")],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.type).toBe("compose");
    expect(candidates[0]).toMatchObject({
      name: "demo",
      identifier: "demo",
      path: "/srv/app",
      config: {
        projectName: "demo",
        configFiles: ["/srv/app/compose.yml"],
        workdir: "/srv/app",
        buildServices: [],
      },
    });
  });

  it("keeps a monorepo parent without an exact compose workdir match", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/app")],
      containers: [],
      systemd: [],
      git: [repoAt("/srv")],
    });

    expect(candidates).toHaveLength(2);
    expect(types(candidates)).toEqual(["compose:demo", "git:/srv"]);
  });

  it("removes only the exact git repo at a compose workdir", () => {
    const exact = buildCandidates({
      compose: [composeAt("/srv/app")],
      containers: [],
      systemd: [],
      git: [repoAt("/srv/app")],
    });
    expect(exact).toHaveLength(1);
    expect(exact[0]?.type).toBe("compose");

    const parent = buildCandidates({
      compose: [composeAt("/srv/app")],
      containers: [],
      systemd: [],
      git: [repoAt("/srv/app"), repoAt("/srv")],
    });
    expect(types(parent)).toEqual(["compose:demo", "git:/srv"]);
  });

  it("preserves several compose projects in one repository", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/app", "frontend"), composeAt("/srv/app", "backend")],
      containers: [],
      systemd: [],
      git: [repoAt("/srv/app")],
    });

    expect(types(candidates)).toEqual(["compose:backend", "compose:frontend"]);
  });

  it("turns a systemd unit inside a git repo into the git restart target", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [unitIn("/srv/app", "demo-api.service")],
      git: [repoAt("/srv/app")],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "git",
      identifier: "/srv/app",
      path: "/srv/app",
      config: {
        repoPath: "/srv/app",
        restartKind: "systemd",
        systemdUnit: "demo-api.service",
        restartCommand: "sudo -n systemctl restart 'demo-api.service'",
      },
    });
  });

  it("matches a systemd unit in a nested path only to the most specific repo", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [unitIn("/srv/monorepo/app", "nested.service")],
      git: [repoAt("/srv/monorepo"), repoAt("/srv/monorepo/app")],
    });

    expect(types(candidates)).toEqual(["git:/srv/monorepo", "git:/srv/monorepo/app"]);
    const nested = candidates.find((candidate) => candidate.identifier === "/srv/monorepo/app");
    expect(nested).toMatchObject({
      type: "git",
      config: { restartKind: "systemd", systemdUnit: "nested.service" },
    });
    const parent = candidates.find((candidate) => candidate.identifier === "/srv/monorepo");
    expect(parent).toMatchObject({ type: "git", config: { restartKind: null } });
  });

  it("drops a systemd unit when its repo was taken over by a compose workdir", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/app")],
      containers: [],
      systemd: [unitIn("/srv/app", "demo-api.service")],
      git: [repoAt("/srv/app")],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.type).toBe("compose");
  });

  it("keeps a systemd unit with no git repository as its own candidate", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [unitIn("/opt/jobs", "batch.service")],
      git: [],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "systemd",
      name: "batch.service",
      identifier: "batch.service",
      path: "/opt/jobs",
      config: { unit: "batch.service", repoPath: null, updateCommand: null },
    });
  });

  it("filters systemd working directories owned by the OS", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [
        unitIn("/usr/lib/systemd", "usr.service"),
        unitIn("/lib/systemd", "lib.service"),
        unitIn("/etc/systemd", "etc.service"),
        unitIn("/opt/app", "app.service"),
      ],
      git: [],
    });

    expect(types(candidates)).toEqual(["systemd:app.service"]);
  });

  it("skips compose-label containers but keeps standalone containers", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [container("inside", "demo"), container("redis")],
      systemd: [],
      git: [],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "container",
      name: "redis",
      identifier: "redis",
      path: null,
      config: { containerName: "redis", image: "redis:1" },
    });
  });

  it("normalizes paths before deduplicating repeated sources", () => {
    const candidates = buildCandidates({
      compose: [composeAt("/srv/app"), composeAt("/srv/app/")],
      containers: [container("redis"), container("redis")],
      systemd: [
        unitIn("/srv/other//sub", "demo.service"),
        unitIn("/srv/other/sub", "demo.service"),
      ],
      git: [repoAt("/srv/repo"), repoAt("/srv/repo/")],
    });

    expect(types(candidates)).toEqual([
      "compose:demo",
      "git:/srv/repo",
      "systemd:demo.service",
      "container:redis",
    ]);
  });

  it("uses an inferred git config when supplied and keeps its restart target", () => {
    const source = repoAt("/srv/app");
    source.config = {
      repoPath: "/srv/app",
      branch: "main",
      remote: "origin",
      buildCommand: "npm ci && npm run build",
      restartCommand: "systemctl restart 'custom.service'",
      restartKind: "systemd",
      systemdUnit: "custom.service",
      composeProject: null,
    };

    const [candidate] = buildCandidates({
      compose: [],
      containers: [],
      systemd: [],
      git: [source],
    });

    expect(candidate).toMatchObject({
      type: "git",
      name: "app",
      identifier: "/srv/app",
      config: { buildCommand: "npm ci && npm run build", systemdUnit: "custom.service" },
    });
  });

  it.each(["/opt/torrserver/TorrServer-linux-amd64", "/opt/torrserver/TorrServer-linux-amd64-gst"])(
    "presets TorrServer for the official binary %s",
    (binary) => {
      const [candidate] = buildCandidates({
        compose: [],
        containers: [],
        systemd: [torrserverUnit(binary, "torrserver")],
        git: [],
      });

      expect(candidate).toMatchObject({
        type: "systemd",
        identifier: "torrserver.service",
        path: "/opt/torrserver",
        config: {
          unit: "torrserver.service",
          repoPath: null,
          versionCommand: `${shellQuote(binary)} --version | awk '{print $2}'`,
          latestVersionCommand:
            'curl -fsSL --max-time 30 \'https://api.github.com/repos/YouROK/TorrServer/releases?per_page=100\' | grep -oE \'"tag_name":[[:space:]]*"MatriX\\.[^"]+"\' | head -n1 | sed -E \'s/.*"([^"]+)".*/\\1/\'',
        },
      });
      expect(() => parseServiceConfig("systemd", candidate?.config)).not.toThrow();
      const updateCommand = (candidate?.config as { updateCommand: string }).updateCommand;
      expect(updateCommand).toMatch(/^bash -c '/);
      expect(updateCommand).toContain("installTorrServerLinux.sh");
      expect(updateCommand).toContain('bash "$tmp" --update --silent');
      expect(updateCommand).not.toContain("--root");
      expect(updateCommand).toContain("mktemp");
      expect(updateCommand).toContain("trap");
      expect(updateCommand).not.toContain("umask");
      expect(updateCommand).toContain('rm -f "$tmp"');
      expect(updateCommand).not.toContain("\\$tmp");
      expect(updateCommand).toContain("EXIT HUP INT TERM");
    },
  );

  it.each([
    { label: "unset user", user: null, root: true },
    { label: "explicit root", user: "root", root: true },
    { label: "numeric root", user: "0", root: true },
    { label: "service user", user: "torrserver", root: false },
  ])("adds --root only for $label", ({ user, root }) => {
    const [candidate] = buildCandidates({
      compose: [],
      containers: [],
      systemd: [torrserverUnit("/opt/torrserver/TorrServer-linux-amd64", user)],
      git: [],
    });

    const updateCommand = (candidate?.config as { updateCommand: string }).updateCommand;
    expect(updateCommand.includes("--update --silent --root")).toBe(root);
  });

  it("falls back to the official ExecStart directory when WorkingDirectory is empty", () => {
    const [candidate] = buildCandidates({
      compose: [],
      containers: [],
      systemd: [
        torrserverUnit(
          "/opt/torrserver/TorrServer-linux-amd64",
          "root",
          "torrserver.service",
          null,
        ),
      ],
      git: [],
    });

    expect(candidate).toMatchObject({
      type: "systemd",
      identifier: "torrserver.service",
      path: "/opt/torrserver",
      config: {
        unit: "torrserver.service",
        versionCommand: expect.stringContaining("--version"),
        latestVersionCommand: expect.stringContaining("api.github.com/repos/YouROK/TorrServer"),
      },
    });
  });

  it("skips unrelated units without a WorkingDirectory", () => {
    const candidates = buildCandidates({
      compose: [],
      containers: [],
      systemd: [
        {
          unit: "orphan.service",
          load: "loaded",
          active: "active",
          sub: "running",
          description: "Orphan",
          workingDirectory: null,
          execStart: "/usr/local/bin/orphan",
          user: "root",
        },
      ],
      git: [],
    });

    expect(candidates).toEqual([]);
  });

  it("does not preset a unit merely named torrserver with another executable", () => {
    const [candidate] = buildCandidates({
      compose: [],
      containers: [],
      systemd: [torrserverUnit("/usr/local/bin/torrserver", "root")],
      git: [],
    });

    expect(candidate).toMatchObject({
      type: "systemd",
      config: {
        updateCommand: null,
        versionCommand: null,
        latestVersionCommand: null,
      },
    });
  });

  it("quotes the discovered binary path in the version command", () => {
    const binary = "/opt/torrserver/TorrServer-linux amd64";
    const [candidate] = buildCandidates({
      compose: [],
      containers: [],
      systemd: [torrserverUnit(binary, "root")],
      git: [],
    });

    expect((candidate?.config as { versionCommand: string }).versionCommand).toBe(
      `${shellQuote(binary)} --version | awk '{print $2}'`,
    );
  });

  it("does not guess commands for unrelated or unparseable units", () => {
    const unrelated = buildCandidates({
      compose: [],
      containers: [],
      systemd: [
        { ...unitIn("/opt/jobs", "batch.service"), execStart: "/opt/jobs/runner", user: "root" },
        { ...unitIn("/opt/app", "app.service"), execStart: "/usr/local/bin/app", user: "app" },
        { ...unitIn("/opt/torrserver", "torrserver.service"), execStart: null, user: "root" },
      ],
      git: [],
    });

    expect(unrelated).toHaveLength(3);
    for (const candidate of unrelated) {
      expect(candidate).toMatchObject({
        type: "systemd",
        config: {
          repoPath: null,
          updateCommand: null,
          versionCommand: null,
          latestVersionCommand: null,
        },
      });
    }
  });
});

describe("pickSystemdUnitForRepo", () => {
  it("returns the deterministic first unit inside the repo", () => {
    const units = [unitIn("/srv/app", "b.service"), unitIn("/srv/app/sub", "a.service")];

    expect(pickSystemdUnitForRepo(units, "/srv/app")?.unit).toBe("a.service");
    expect(pickSystemdUnitForRepo(units, "/srv/other")).toBeNull();
  });

  it("does not match a sibling path sharing a textual prefix", () => {
    expect(pickSystemdUnitForRepo([unitIn("/srv/application")], "/srv/app")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { buildComposeRestartCommand, inferGitConfig } from "@/lib/discovery/strategy";
import type { FileProbe, GitRepoInfo } from "@/lib/discovery/types";
import { UpdaterError } from "@/lib/errors";

type FakeProbe = FileProbe & { reads: string[] };

function fakeProbe(files: Record<string, string> = {}): FakeProbe {
  const reads: string[] = [];
  return {
    reads,
    exists: (path) => Promise.resolve(Object.hasOwn(files, path)),
    read: (path) => {
      reads.push(path);
      const content = files[path];
      if (content === undefined) {
        return Promise.reject(new Error(`unexpected read of ${path}`));
      }
      return Promise.resolve(content);
    },
  };
}

function gitRepo(overrides: Partial<GitRepoInfo> = {}): GitRepoInfo {
  return {
    path: "/srv/app",
    branch: "main",
    remote: "git@github.com:acme/app.git",
    head: "abc123",
    upstream: "origin/main",
    ...overrides,
  };
}

function composeProject() {
  return {
    kind: "compose" as const,
    projectName: "demo",
    configFiles: ["/srv/app/compose.yaml"],
    workdir: "/srv/app",
  };
}

describe("inferGitConfig compose priority", () => {
  it("prefers compose over package.json and builds exact compose commands", async () => {
    const probe = fakeProbe({
      "/srv/app/compose.yaml": "name: demo\nservices:\n  web:\n    build: .\n",
      "/srv/app/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
    });

    await expect(inferGitConfig(probe, gitRepo(), composeProject())).resolves.toEqual({
      repoPath: "/srv/app",
      branch: "main",
      remote: "git@github.com:acme/app.git",
      buildCommand:
        "docker compose -p 'demo' -f '/srv/app/compose.yaml' --project-directory '/srv/app' build",
      restartCommand:
        "docker compose -p 'demo' -f '/srv/app/compose.yaml' --project-directory '/srv/app' up -d",
      restartKind: "compose",
      systemdUnit: null,
      composeProject: "demo",
    });
  });

  it("omits -p when the compose project name would be derived from the directory", async () => {
    const probe = fakeProbe({ "/srv/app/compose.yaml": "services:\n  web:\n    image: nginx\n" });

    const config = await inferGitConfig(probe, gitRepo(), "compose");

    expect(config.buildCommand).toBe(
      "docker compose -f '/srv/app/compose.yaml' --project-directory '/srv/app' build",
    );
    expect(config.restartCommand).toBe(
      "docker compose -f '/srv/app/compose.yaml' --project-directory '/srv/app' up -d",
    );
    expect(config.restartKind).toBe("compose");
    expect(config.composeProject).toBeNull();
  });

  it.each(["/srv/MyApp", "/srv/app.local"])(
    "does not pass an unnormalized directory name as the compose project (%s)",
    async (repoPath) => {
      const probe = fakeProbe({ [`${repoPath}/compose.yaml`]: "services: {}\n" });

      const config = await inferGitConfig(probe, gitRepo({ path: repoPath }), "compose");

      expect(config.composeProject).toBeNull();
      expect(config.buildCommand).toBe(
        `docker compose -f '${repoPath}/compose.yaml' --project-directory '${repoPath}' build`,
      );
      expect(config.restartCommand).toBe(
        `docker compose -f '${repoPath}/compose.yaml' --project-directory '${repoPath}' up -d`,
      );
      expect(config.restartCommand).not.toContain(" -p ");
    },
  );

  it("uses the YAML project name when no compose target details are supplied", async () => {
    const probe = fakeProbe({ "/srv/app/compose.yml": "name: from-yaml\nservices: {}\n" });

    const config = await inferGitConfig(probe, gitRepo(), "compose");

    expect(config.composeProject).toBe("from-yaml");
    expect(config.restartCommand).toContain("-p 'from-yaml'");
  });

  it("quotes paths with spaces and apostrophes in compose commands", async () => {
    const probe = fakeProbe({});
    const config = await inferGitConfig(probe, gitRepo({ path: "/srv/my app" }), {
      kind: "compose",
      projectName: "my app",
      configFiles: ["/srv/my app/compose.yml"],
      workdir: "/srv/my app",
    });

    expect(config.restartCommand).toBe(
      "docker compose -p 'my app' -f '/srv/my app/compose.yml' --project-directory '/srv/my app' up -d",
    );

    const injected = await inferGitConfig(probe, gitRepo({ path: "/srv/my app" }), {
      kind: "compose",
      projectName: "evil'; rm -rf /",
      configFiles: ["/srv/my app/compose.yml"],
      workdir: "/srv/my app",
    });
    expect(injected.restartCommand).toContain("-p 'evil'\\''; rm -rf /'");
  });

  it("returns a null restart when compose is requested without a project", async () => {
    const config = await inferGitConfig(fakeProbe(), gitRepo(), "compose");

    expect(config.restartKind).toBe("compose");
    expect(config.composeProject).toBeNull();
    expect(config.restartCommand).toBeNull();
  });
});

describe("inferGitConfig build detection", () => {
  it("uses npm ci when a package lock exists and appends the build script", async () => {
    const probe = fakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { build: "next build" } }),
      "/srv/app/package-lock.json": "{}",
    });

    const config = await inferGitConfig(probe, gitRepo(), "custom");

    expect(config.buildCommand).toBe("npm ci && npm run build");
  });

  it("uses npm install without a lockfile", async () => {
    const probe = fakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
    });

    const config = await inferGitConfig(probe, gitRepo(), "custom");

    expect(config.buildCommand).toBe("npm install && npm run build");
  });

  it("accepts npm-shrinkwrap.json as a lockfile", async () => {
    const probe = fakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
      "/srv/app/npm-shrinkwrap.json": "{}",
    });

    const config = await inferGitConfig(probe, gitRepo(), "custom");

    expect(config.buildCommand).toBe("npm ci && npm run build");
  });

  it("only adds npm run build when scripts.build is a non-empty string", async () => {
    const withoutBuild = fakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { start: "node index.js" } }),
      "/srv/app/package-lock.json": "{}",
    });
    const emptyBuild = fakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { build: "   " } }),
    });
    const malformed = fakeProbe({ "/srv/app/package.json": "{" });

    expect((await inferGitConfig(withoutBuild, gitRepo(), "custom")).buildCommand).toBe("npm ci");
    expect((await inferGitConfig(emptyBuild, gitRepo(), "custom")).buildCommand).toBe(
      "npm install",
    );
    expect((await inferGitConfig(malformed, gitRepo(), "custom")).buildCommand).toBe("npm install");
  });

  it("prefers package.json over Makefile", async () => {
    const probe = fakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
      "/srv/app/Makefile": "build:\n\tgo build ./...\n",
    });

    expect((await inferGitConfig(probe, gitRepo(), "custom")).buildCommand).toBe(
      "npm install && npm run build",
    );
  });

  it("uses make build only when the Makefile has a build target", async () => {
    const withTarget = fakeProbe({
      "/srv/app/Makefile": "all:\n\ttrue\nbuild:\n\tgo build -o app .\n",
      "/srv/app/go.mod": "module example.com/app\n",
    });
    const withoutTarget = fakeProbe({
      "/srv/app/Makefile": "all:\n\ttrue\n",
      "/srv/app/go.mod": "module example.com/app\n",
    });

    expect((await inferGitConfig(withTarget, gitRepo(), "custom")).buildCommand).toBe("make build");
    expect((await inferGitConfig(withoutTarget, gitRepo(), "custom")).buildCommand).toBe(
      "go build ./...",
    );
  });

  it("falls back to go.mod and pyproject.toml", async () => {
    const go = fakeProbe({ "/srv/app/go.mod": "module example.com/app\n" });
    const python = fakeProbe({ "/srv/app/pyproject.toml": "[project]\nname = 'app'\n" });

    expect((await inferGitConfig(go, gitRepo(), "custom")).buildCommand).toBe("go build ./...");
    expect((await inferGitConfig(python, gitRepo(), "custom")).buildCommand).toBe(
      "python3 -m pip install -e .",
    );
  });

  it("returns null build and restart commands when nothing is detected", async () => {
    const config = await inferGitConfig(fakeProbe(), gitRepo(), "custom");

    expect(config).toEqual({
      repoPath: "/srv/app",
      branch: "main",
      remote: "git@github.com:acme/app.git",
      buildCommand: null,
      restartCommand: null,
      restartKind: "custom",
      systemdUnit: null,
      composeProject: null,
    });
  });
});

describe("inferGitConfig restart targets", () => {
  it("uses sudo -n for non-root systemd restarts and quotes the unit", async () => {
    const probe = fakeProbe();

    const config = await inferGitConfig(probe, gitRepo(), {
      kind: "systemd",
      unit: "api.service",
    });

    expect(config.restartKind).toBe("systemd");
    expect(config.systemdUnit).toBe("api.service");
    expect(config.restartCommand).toBe("sudo -n systemctl restart 'api.service'");
  });

  it("omits sudo for root systemd restarts", async () => {
    const config = await inferGitConfig(fakeProbe(), gitRepo(), {
      kind: "systemd",
      unit: "api.service",
      isRoot: true,
    });

    expect(config.restartCommand).toBe("systemctl restart 'api.service'");
  });

  it("quotes systemd units with shell metacharacters", async () => {
    const config = await inferGitConfig(fakeProbe(), gitRepo(), {
      kind: "systemd",
      unit: "evil; rm -rf /",
    });

    expect(config.restartCommand).toBe("sudo -n systemctl restart 'evil; rm -rf /'");
  });

  it("keeps systemd kind but no command for a bare systemd target", async () => {
    const config = await inferGitConfig(fakeProbe(), gitRepo(), "systemd");

    expect(config.restartKind).toBe("systemd");
    expect(config.systemdUnit).toBeNull();
    expect(config.restartCommand).toBeNull();
  });

  it("rejects an empty systemd unit", async () => {
    await expect(
      inferGitConfig(fakeProbe(), gitRepo(), { kind: "systemd", unit: "  " }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("passes a custom restart command through, trimmed", async () => {
    const config = await inferGitConfig(fakeProbe(), gitRepo(), {
      kind: "custom",
      command: "  systemctl restart api  ",
    });

    expect(config.restartKind).toBe("custom");
    expect(config.restartCommand).toBe("systemctl restart api");
  });

  it("returns a null custom restart command for empty or bare custom targets", async () => {
    const empty = await inferGitConfig(fakeProbe(), gitRepo(), {
      kind: "custom",
      command: "   ",
    });
    const bare = await inferGitConfig(fakeProbe(), gitRepo(), "custom");

    expect(empty.restartCommand).toBeNull();
    expect(bare.restartCommand).toBeNull();
  });

  it("rejects a relative repository path and partial compose targets", async () => {
    await expect(
      inferGitConfig(fakeProbe(), gitRepo({ path: "relative/repo" }), "custom"),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });

    await expect(
      inferGitConfig(fakeProbe(), gitRepo(), {
        kind: "compose",
        projectName: "demo",
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});

describe("buildComposeRestartCommand", () => {
  it("builds an exact quoted command for multiple files", () => {
    expect(
      buildComposeRestartCommand({
        projectName: "demo",
        configFiles: ["/srv/a c/compose.yml", "/srv/a c/override.yml"],
        workdir: "/srv/a c",
        buildServices: [],
      }),
    ).toBe(
      "docker compose -p 'demo' -f '/srv/a c/compose.yml' -f '/srv/a c/override.yml' --project-directory '/srv/a c' up -d",
    );
  });

  it("rejects missing files, empty project names and unsafe paths", () => {
    expect(() =>
      buildComposeRestartCommand({
        projectName: "demo",
        configFiles: [],
        workdir: "/srv/app",
        buildServices: [],
      }),
    ).toThrow(UpdaterError);

    expect(() =>
      buildComposeRestartCommand({
        projectName: "  ",
        configFiles: ["/srv/app/compose.yml"],
        workdir: "/srv/app",
        buildServices: [],
      }),
    ).toThrow(UpdaterError);

    expect(() =>
      buildComposeRestartCommand({
        projectName: "demo",
        configFiles: ["relative/compose.yml"],
        workdir: "/srv/app",
        buildServices: [],
      }),
    ).toThrow(UpdaterError);

    expect(() =>
      buildComposeRestartCommand({
        projectName: "demo",
        configFiles: ["/srv/app/compose.yml"],
        workdir: "/srv/../app",
        buildServices: [],
      }),
    ).toThrow(UpdaterError);
  });
});

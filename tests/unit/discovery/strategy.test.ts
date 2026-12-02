import { describe, expect, it } from "vitest";
import type { FileProbe, GitRepoInfo, RestartTarget } from "@/lib/discovery/types";
import { buildComposeRestartCommand, inferGitConfig } from "@/lib/discovery/strategy";
import type { ComposeConfig } from "@/lib/domain/service-config";

class FakeProbe implements FileProbe {
  readonly calls: string[] = [];

  constructor(private readonly files: Record<string, string>) {}

  async exists(filePath: string): Promise<boolean> {
    this.calls.push(`exists:${filePath}`);
    return Object.hasOwn(this.files, filePath);
  }

  async read(filePath: string): Promise<string> {
    this.calls.push(`read:${filePath}`);
    const content = this.files[filePath];
    if (content === undefined) {
      throw new Error(`ENOENT: ${filePath}`);
    }
    return content;
  }
}

function repo(overrides: Partial<GitRepoInfo> = {}): GitRepoInfo {
  return {
    repoPath: "/srv/app",
    branch: "main",
    remote: "origin",
    head: "4f3a2b1c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a",
    dirty: false,
    ...overrides,
  };
}

const PACKAGE_JSON = JSON.stringify({
  name: "demo",
  scripts: { build: "next build" },
});

describe("buildComposeRestartCommand", () => {
  it("quotes the project, every config file, and the project directory", () => {
    const config: ComposeConfig = {
      projectName: "demo stack",
      configFiles: ["/srv/a b/compose.yml", "/srv/a b/compose.override.yml"],
      workdir: "/srv/a b",
      buildServices: [],
    };

    expect(buildComposeRestartCommand(config)).toBe(
      "docker compose -p 'demo stack' -f '/srv/a b/compose.yml' -f '/srv/a b/compose.override.yml' --project-directory '/srv/a b' up -d",
    );
  });

  it("keeps shell metacharacters inside single-quoted literals", () => {
    const config: ComposeConfig = {
      projectName: "demo's app",
      configFiles: ["/srv/app/compose.yml;reboot"],
      workdir: "/srv/app $(id)",
      buildServices: [],
    };

    const command = buildComposeRestartCommand(config);

    expect(command).toContain("-p 'demo'\\''s app'");
    expect(command).toContain("-f '/srv/app/compose.yml;reboot'");
    expect(command).toContain("--project-directory '/srv/app $(id)'");
  });
});

describe("inferGitConfig", () => {
  it("prefers a compose file over every other build marker", async () => {
    const probe = new FakeProbe({
      "/srv/app/compose.yaml": "services: {}",
      "/srv/app/package.json": PACKAGE_JSON,
      "/srv/app/package-lock.json": "{}",
      "/srv/app/Makefile": "build:\n\ttsc\n",
      "/srv/app/go.mod": "module example.com/app\n",
      "/srv/app/pyproject.toml": "[project]\nname = 'app'\n",
    });

    await expect(
      inferGitConfig(probe, repo(), {
        kind: "systemd",
        unit: "demo-api.service",
        isRoot: false,
      }),
    ).resolves.toEqual({
      repoPath: "/srv/app",
      branch: "main",
      remote: "origin",
      buildCommand: "docker compose build",
      restartCommand: "sudo -n systemctl restart 'demo-api.service'",
      restartKind: "systemd",
      systemdUnit: "demo-api.service",
      composeProject: null,
    });
  });

  it("uses npm ci for package-lock.json and npm install without a lock file", async () => {
    const lockedProbe = new FakeProbe({
      "/srv/app/package.json": PACKAGE_JSON,
      "/srv/app/package-lock.json": "{}",
    });

    expect((await inferGitConfig(lockedProbe, repo(), null)).buildCommand).toBe(
      "npm ci && npm run build",
    );

    const unlockedProbe = new FakeProbe({ "/srv/app/package.json": PACKAGE_JSON });
    expect((await inferGitConfig(unlockedProbe, repo(), null)).buildCommand).toBe(
      "npm install && npm run build",
    );
  });

  it("falls through a package.json without a build script to Makefile, go.mod, or pyproject", async () => {
    const makeProbe = new FakeProbe({
      "/srv/app/package.json": JSON.stringify({ scripts: { test: "vitest" } }),
      "/srv/app/Makefile": "all:\n\ttsc\nbuild:\n\ttsc\n",
    });
    expect((await inferGitConfig(makeProbe, repo(), null)).buildCommand).toBe("make build");

    const goProbe = new FakeProbe({ "/srv/app/go.mod": "module example.com/app\n" });
    expect((await inferGitConfig(goProbe, repo(), null)).buildCommand).toBe("go build ./...");

    const pythonProbe = new FakeProbe({
      "/srv/app/pyproject.toml": "[project]\nname = 'app'\n",
    });
    expect((await inferGitConfig(pythonProbe, repo(), null)).buildCommand).toBe(
      "python3 -m pip install -e .",
    );
  });

  it("omits sudo for a root systemd restart", async () => {
    const probe = new FakeProbe({ "/srv/app/go.mod": "module example.com/app\n" });

    const config = await inferGitConfig(probe, repo(), {
      kind: "systemd",
      unit: "demo-api.service",
      isRoot: true,
    });

    expect(config.restartCommand).toBe("systemctl restart 'demo-api.service'");
    expect(config.restartKind).toBe("systemd");
  });

  it("uses the compose restart helper for a compose restart target", async () => {
    const composeConfig: ComposeConfig = {
      projectName: "demo",
      configFiles: ["/srv/app/compose.yml", "/srv/app/compose.override.yml"],
      workdir: "/srv/app",
      buildServices: ["api"],
    };
    const probe = new FakeProbe({ "/srv/app/compose.yml": "services: {}\n" });

    const config = await inferGitConfig(probe, repo(), {
      kind: "compose",
      config: composeConfig,
    });

    expect(config.restartCommand).toBe(buildComposeRestartCommand(composeConfig));
    expect(config.restartKind).toBe("compose");
    expect(config.systemdUnit).toBeNull();
    expect(config.composeProject).toBe("demo");
  });

  it("passes through a custom restart command", async () => {
    const probe = new FakeProbe({ "/srv/app/compose.yml": "services: {}\n" });

    const config = await inferGitConfig(probe, repo(), {
      kind: "custom",
      command: "/usr/local/bin/restart-app --now",
    });

    expect(config.restartCommand).toBe("/usr/local/bin/restart-app --now");
    expect(config.restartKind).toBe("custom");
    expect(config.systemdUnit).toBeNull();
    expect(config.composeProject).toBeNull();
  });

  it("leaves build and restart empty when nothing is detected", async () => {
    const probe = new FakeProbe({});

    const config = await inferGitConfig(probe, repo(), null);

    expect(config).toEqual({
      repoPath: "/srv/app",
      branch: "main",
      remote: "origin",
      buildCommand: null,
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    });
  });

  it("treats malformed package.json and unreadable files as absent", async () => {
    const malformed = new FakeProbe({
      "/srv/app/package.json": "{not json",
      "/srv/app/go.mod": "module example.com/app\n",
    });
    expect((await inferGitConfig(malformed, repo(), null)).buildCommand).toBe("go build ./...");

    const unreadable: FileProbe = {
      async exists(filePath) {
        return filePath === "/srv/app/package.json";
      },
      async read() {
        throw new Error("permission denied");
      },
    };

    await expect(inferGitConfig(unreadable, repo(), null)).resolves.toMatchObject({
      buildCommand: null,
    });
  });

  it("preserves missing branch and remote metadata as null", async () => {
    const probe = new FakeProbe({});

    const config = await inferGitConfig(
      probe,
      repo({ branch: null, remote: null }),
      null as RestartTarget | null,
    );

    expect(config.branch).toBeNull();
    expect(config.remote).toBeNull();
  });
});

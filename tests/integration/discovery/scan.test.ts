import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { executorFileProbe } from "@/lib/discovery/file-probe";
import { scanServer } from "@/lib/discovery";
import { persistScanResult } from "@/lib/discovery/persist";
import type { ScanResult } from "@/lib/discovery/types";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import { listServicesByServer, upsertDiscoveredService } from "@/lib/db/repositories/services";
import type { ExecResult, ExecContext, RemoteExecutor, LogSink } from "@/lib/ssh/types";
import { UpdaterError } from "@/lib/errors";

import { createTestDb } from "../../helpers/db";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), "utf8");
}

type CommandMatcher = RegExp | ((command: string) => boolean);

interface FakeRule {
  match: CommandMatcher;
  result: ExecResult | ((command: string) => ExecResult);
}

interface FakeOptions {
  rules?: FakeRule[];
  fail?: RegExp[];
  files?: Record<string, string>;
  signal?: AbortSignal;
}

function matches(matcher: CommandMatcher, command: string): boolean {
  return typeof matcher === "function" ? matcher(command) : matcher.test(command);
}

class FakeExecutor implements RemoteExecutor {
  readonly commands: string[] = [];
  isRoot = false;

  constructor(private readonly options: FakeOptions = {}) {}

  async exec(command: string): Promise<ExecResult> {
    this.commands.push(command);

    for (const pattern of this.options.fail ?? []) {
      if (pattern.test(command)) {
        throw new UpdaterError("COMMAND_FAILED", `simulated failure: ${command}`);
      }
    }

    for (const rule of this.options.rules ?? []) {
      if (matches(rule.match, command)) {
        return typeof rule.result === "function" ? rule.result(command) : rule.result;
      }
    }

    // Files do not exist unless a test says otherwise.
    if (command.includes("test -e ")) {
      return { stdout: "", stderr: "", code: 1 };
    }

    return { stdout: "", stderr: "", code: 0 };
  }

  async stream(command: string): Promise<ExecResult> {
    return this.exec(command);
  }

  async readFile(path: string): Promise<string> {
    const value = this.options.files?.[path];
    if (value === undefined) {
      throw new UpdaterError("COMMAND_FAILED", `simulated missing file: ${path}`);
    }
    return value;
  }

  close(): void {}
}

interface FakeCtx extends ExecContext {
  executor: FakeExecutor;
  logs: string[];
}

function fakeCtx(options: FakeOptions = {}): FakeCtx {
  const executor = new FakeExecutor(options);
  const logs: string[] = [];
  const log: LogSink = {
    info: (message) => logs.push(message),
    stdout: (chunk) => logs.push(chunk),
    stderr: (chunk) => logs.push(chunk),
    command: (command) => logs.push(command),
  };

  return {
    executor,
    isRoot: false,
    arch: "amd64",
    log,
    timeoutMs: 120_000,
    signal: options.signal ?? new AbortController().signal,
    logs,
  };
}

function summaryRules(): FakeRule[] {
  return [
    {
      match: /command -v docker$/,
      result: { stdout: "/usr/bin/docker\n", stderr: "", code: 0 },
    },
    {
      match: /docker --version$/,
      result: {
        stdout: "Docker version 27.1.1, build deadbee\n",
        stderr: "",
        code: 0,
      },
    },
    {
      match: /docker compose version$/,
      result: { stdout: "Docker Compose version v2.29.1\n", stderr: "", code: 0 },
    },
    {
      match: /command -v systemctl$/,
      result: { stdout: "/usr/bin/systemctl\n", stderr: "", code: 0 },
    },
    {
      match: /command -v apt-get$/,
      result: { stdout: "/usr/bin/apt-get\n", stderr: "", code: 0 },
    },
  ];
}

function rulesFor(extra: FakeRule[]): FakeRule[] {
  return [...summaryRules(), ...extra];
}

function gitRules(repo: string, branch = "main"): FakeRule[] {
  const quoted = `'${repo}'`;
  return [
    {
      match: (command) => command.includes(`git -C ${quoted} rev-parse --abbrev-ref HEAD`),
      result: { stdout: `${branch}\n`, stderr: "", code: 0 },
    },
    {
      match: (command) => command.includes(`git -C ${quoted} config --get remote.origin.url`),
      result: { stdout: "git@example.com:example/app.git\n", stderr: "", code: 0 },
    },
    {
      match: (command) =>
        /git -C '[^']*' rev-parse HEAD$/.test(command) && command.includes(quoted),
      result: { stdout: "abc123\n", stderr: "", code: 0 },
    },
    {
      match: (command) =>
        command.includes(`git -C ${quoted} rev-parse --abbrev-ref --symbolic-full-name`),
      result: { stdout: "origin/main\n", stderr: "", code: 0 },
    },
  ];
}

describe("scanServer", () => {
  it("reports a compose failure as a warning without inventing an empty success", async () => {
    const ctx = fakeCtx({
      rules: summaryRules(),
      fail: [/docker compose ls/],
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });

    expect(result.warnings.join(" ")).toMatch(/compose/i);
    expect(result.candidates).toEqual([]);
    expect(result.environment.os).toEqual({
      name: "Ubuntu",
      version: "24.04.1 LTS (Noble Numbat)",
    });
    expect(result.environment.dockerVersion).toBe("27.1.1");
    expect(result.environment.composeVersion).toBe("v2.29.1");
  });

  it("turns malformed compose output into a warning instead of an empty scan", async () => {
    const ctx = fakeCtx({
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: "not json", stderr: "", code: 0 },
        },
      ]),
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });

    expect(result.warnings.join(" ")).toMatch(/compose/i);
    expect(result.candidates).toEqual([]);
  });

  it("warns on a failed find and keeps partial repositories", async () => {
    const ctx = fakeCtx({
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: "[]", stderr: "", code: 0 },
        },
        {
          match: /docker ps -a --format/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /systemctl list-units/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /find .*\.git/,
          result: {
            stdout: "/srv/api/.git\n",
            stderr: "find: '/srv/missing': No such file or directory\n",
            code: 1,
          },
        },
        ...gitRules("/srv/api"),
      ]),
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv", "/srv/missing"], scanMaxDepth: 4 });

    expect(result.warnings.join(" ")).toMatch(/git find failed/i);
    expect(result.warnings.join(" ")).toContain("No such file or directory");
    expect(
      result.candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`),
    ).toContain("git:/srv/api");
    expect(result.steps?.git).toBe(false);
  });

  it("warns when repository metadata commands fail repeatedly", async () => {
    const ctx = fakeCtx({
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: "[]", stderr: "", code: 0 },
        },
        {
          match: /docker ps -a --format/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /systemctl list-units/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /find .*\.git/,
          result: { stdout: "/srv/api/.git\n", stderr: "", code: 0 },
        },
      ]),
      fail: [/git -C '\/srv\/api' rev-parse/],
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });

    expect(result.warnings.join(" ")).toMatch(/metadata read failed/i);
    expect(
      result.candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`),
    ).toContain("git:/srv/api");
    expect(result.steps?.git).toBe(true);
  });

  it("rejects an aborted scan instead of returning partial results", async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = fakeCtx({
      signal: controller.signal,
      rules: summaryRules(),
      fail: [/docker compose ls/],
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    await expect(scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 })).rejects.toMatchObject({
      code: "COMMAND_FAILED",
    });
  });

  it("rejects when the signal aborts during the compose fallback", async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = fakeCtx({
      signal: controller.signal,
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: {
            stdout: JSON.stringify([
              { Name: "demo", Status: "running(2)", ConfigFiles: "/srv/demo/compose.yml" },
            ]),
            stderr: "",
            code: 0,
          },
        },
        {
          match: /docker compose .* config --format json/,
          result: { stdout: "", stderr: "unsupported", code: 1 },
        },
      ]),
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    await expect(scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 })).rejects.toMatchObject({
      code: "COMMAND_FAILED",
    });
  });

  it("rejects when the signal aborts during git metadata reads", async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = fakeCtx({
      signal: controller.signal,
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: "[]", stderr: "", code: 0 },
        },
        {
          match: /docker ps -a --format/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /systemctl list-units/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /find .*\.git/,
          result: { stdout: "/srv/api/.git\n", stderr: "", code: 0 },
        },
      ]),
      fail: [/git -C '\/srv\/api' rev-parse/],
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    await expect(scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 })).rejects.toMatchObject({
      code: "COMMAND_FAILED",
    });
  });

  it("discovers compose, git, standalone containers and attaches systemd to git", async () => {
    const ctx = fakeCtx({
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: fixture("compose-ls.json"), stderr: "", code: 0 },
        },
        {
          match: /docker compose .* config --format json/,
          result: { stdout: fixture("compose-config.json"), stderr: "", code: 0 },
        },
        {
          match: /docker ps -a --format/,
          result: { stdout: fixture("docker-ps.jsonl"), stderr: "", code: 0 },
        },
        {
          match: /systemctl list-units/,
          result: { stdout: fixture("systemctl-units.txt"), stderr: "", code: 0 },
        },
        {
          match: /systemctl show/,
          result: { stdout: fixture("systemctl-show.txt"), stderr: "", code: 0 },
        },
        {
          match: /find .*\.git/,
          result: { stdout: "/srv/api/.git\n/srv/demo/.git\n", stderr: "", code: 0 },
        },
        {
          match: /test -e '\/srv\/api\/package\.json'/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /test -e '\/srv\/api\/package-lock\.json'/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        ...gitRules("/srv/api"),
      ]),
      files: {
        "/etc/os-release": fixture("os-release.txt"),
        "/srv/api/package.json": '{"scripts":{"build":"next build"}}',
        "/srv/api/package-lock.json": "{}",
      },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });

    expect(result.warnings).toEqual([]);
    expect(result.environment).toEqual({
      os: { name: "Ubuntu", version: "24.04.1 LTS (Noble Numbat)" },
      dockerVersion: "27.1.1",
      composeVersion: "v2.29.1",
      systemdAvailable: true,
      aptAvailable: true,
    });

    expect(
      result.candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`),
    ).toEqual(["compose:stack", "compose:demo", "git:/srv/api", "container:postgres"]);

    const compose = result.candidates.find(
      (candidate) => candidate.type === "compose" && candidate.identifier === "demo",
    );
    if (compose?.type !== "compose") {
      throw new Error("expected compose candidate");
    }
    expect(compose.path).toBe("/srv/demo");
    expect(compose.config).toEqual({
      projectName: "demo",
      configFiles: ["/srv/demo/compose.yml"],
      workdir: "/srv/demo",
      buildServices: ["web"],
    });

    const git = result.candidates.find((candidate) => candidate.type === "git");
    if (git?.type !== "git") {
      throw new Error("expected git candidate");
    }
    expect(git.config.repoPath).toBe("/srv/api");
    expect(git.config.buildCommand).toBe("npm ci && npm run build");
    expect(git.config.restartKind).toBe("systemd");
    expect(git.config.systemdUnit).toBe("api.service");
    expect(git.config.restartCommand).toBe("sudo -n systemctl restart 'api.service'");
  });

  it("falls back to reading compose YAML when config --format json fails", async () => {
    const ctx = fakeCtx({
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: {
            stdout: JSON.stringify([
              { Name: "demo", Status: "running(2)", ConfigFiles: "/srv/demo/compose.yml" },
            ]),
            stderr: "",
            code: 0,
          },
        },
        {
          match: /docker compose .* config --format json/,
          result: { stdout: "", stderr: "unknown flag --format", code: 1 },
        },
      ]),
      files: {
        "/etc/os-release": fixture("os-release.txt"),
        "/srv/demo/compose.yml": [
          "name: demo",
          "services:",
          "  web:",
          "    build: .",
          "    image: demo-web",
          "  db:",
          "    image: postgres:16",
          "",
        ].join("\n"),
      },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });

    const compose = result.candidates.find((candidate) => candidate.type === "compose");
    if (compose?.type !== "compose") {
      throw new Error("expected compose candidate");
    }
    expect(compose.config.buildServices).toEqual(["web"]);
  });

  it("omits -p for a directory-derived compose restart target", async () => {
    const ctx = fakeCtx({
      rules: rulesFor([
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: "[]", stderr: "", code: 0 },
        },
        {
          match: /docker ps -a --format/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /systemctl list-units/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /find .*\.git/,
          result: { stdout: "/srv/api/.git\n", stderr: "", code: 0 },
        },
        {
          match: /test -e '\/srv\/api\/compose\.yml'/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        ...gitRules("/srv/api"),
      ]),
      files: {
        "/etc/os-release": fixture("os-release.txt"),
        "/srv/api/compose.yml": "services:\n  web:\n    image: nginx:1.25\n",
      },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });

    const git = result.candidates.find((candidate) => candidate.type === "git");
    if (git?.type !== "git") {
      throw new Error("expected git candidate");
    }
    expect(git.config.restartKind).toBe("compose");
    expect(git.config.composeProject).toBeNull();
    expect(git.config.restartCommand).toContain("up -d");
    expect(git.config.restartCommand).not.toContain("-p ");
  });
});

describe("executorFileProbe", () => {
  it("checks existence with test -e and reads through readFile", async () => {
    const ctx = fakeCtx({
      rules: [
        {
          match: /test -e '\/srv\/a b'/,
          result: { stdout: "", stderr: "", code: 0 },
        },
        {
          match: /test -e '\/srv\/missing'/,
          result: { stdout: "", stderr: "", code: 1 },
        },
      ],
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    const probe = executorFileProbe(ctx);
    expect(await probe.exists("/srv/a b")).toBe(true);
    expect(await probe.exists("/srv/missing")).toBe(false);
    expect(ctx.executor.commands[0]).toContain("LC_ALL=C test -e '/srv/a b'");
    expect(await probe.read("/etc/os-release")).toContain('NAME="Ubuntu"');
  });

  it("rejects unsafe paths before running a command", async () => {
    const ctx = fakeCtx();

    const probe = executorFileProbe(ctx);
    await expect(probe.exists("../etc/passwd")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(ctx.executor.commands).toEqual([]);
  });
});

describe("persistScanResult", () => {
  function resultFor(): ScanResult {
    const candidates = [
      {
        type: "compose" as const,
        name: "demo",
        identifier: "demo",
        path: "/srv/demo",
        config: {
          projectName: "demo",
          configFiles: ["/srv/demo/compose.yml"],
          workdir: "/srv/demo",
          buildServices: ["web"],
        },
      },
    ];

    return {
      candidates,
      warnings: [],
      environment: {
        os: { name: "Ubuntu", version: "24.04.1 LTS (Noble Numbat)" },
        dockerVersion: "27.1.1",
        composeVersion: "v2.29.1",
        systemdAvailable: true,
        aptAvailable: true,
      },
    };
  }

  it("updates the server, upserts candidates and marks missing services", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "demo",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
    });

    upsertDiscoveredService(
      db,
      server.id,
      {
        type: "compose",
        name: "old",
        identifier: "old",
        path: "/srv/old",
        config: {
          projectName: "old",
          configFiles: ["/srv/old/compose.yml"],
          workdir: "/srv/old",
          buildServices: [],
        },
      },
      1000,
    );

    const first = persistScanResult(db, server.id, resultFor(), 5000);

    expect(first).toEqual({ created: 1, updated: 0, missing: 1 });
    const refreshed = getServer(db, server.id);
    expect(refreshed?.osName).toBe("Ubuntu");
    expect(refreshed?.osVersion).toBe("24.04.1 LTS (Noble Numbat)");
    expect(refreshed?.dockerVersion).toBe("27.1.1");
    expect(refreshed?.composeVersion).toBe("v2.29.1");
    expect(refreshed?.systemdAvailable).toBe(true);
    expect(refreshed?.aptAvailable).toBe(true);
    expect(refreshed?.status).toBe("online");
    expect(refreshed?.lastSeenAt).toBe(5000);

    const services = listServicesByServer(db, server.id);
    expect(services.map((service) => `${service.identifier}:${service.state}`)).toEqual([
      "demo:discovered",
      "old:missing",
    ]);

    const second = persistScanResult(db, server.id, resultFor(), 6000);
    expect(second).toEqual({ created: 0, updated: 1, missing: 0 });
  });

  it("does not mark services of a failed discovery type as missing", async () => {
    const db = createTestDb();
    const server = createServer(db, {
      name: "demo",
      host: "192.0.2.11",
      username: "root",
      keyFile: "id_ed25519",
    });

    upsertDiscoveredService(
      db,
      server.id,
      {
        type: "compose",
        name: "old",
        identifier: "old",
        path: "/srv/old",
        config: {
          projectName: "old",
          configFiles: ["/srv/old/compose.yml"],
          workdir: "/srv/old",
          buildServices: [],
        },
      },
      1000,
    );

    const ctx = fakeCtx({
      rules: rulesFor([
        { match: /docker ps -a --format/, result: { stdout: "", stderr: "", code: 0 } },
        { match: /systemctl list-units/, result: { stdout: "", stderr: "", code: 0 } },
        { match: /find .*\.git/, result: { stdout: "", stderr: "", code: 0 } },
      ]),
      fail: [/docker compose ls/],
      files: { "/etc/os-release": fixture("os-release.txt") },
    });

    const result = await scanServer(ctx, { scanRoots: ["/srv"], scanMaxDepth: 4 });
    expect(result.steps?.compose).toBe(false);

    const persisted = persistScanResult(db, server.id, result, 5000);

    expect(persisted).toEqual({ created: 0, updated: 0, missing: 0 });
    const services = listServicesByServer(db, server.id);
    expect(services.map((service) => `${service.identifier}:${service.state}`)).toEqual([
      "old:discovered",
    ]);
  });

  it("rejects a missing server", () => {
    const db = createTestDb();

    expect(() => persistScanResult(db, "missing", resultFor(), 5000)).toThrow(/not found/i);
  });
});

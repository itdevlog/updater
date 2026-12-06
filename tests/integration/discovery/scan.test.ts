import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../helpers/db";
import { createServer, getServer } from "@/lib/db/repositories/servers";
import {
  getService,
  setServiceState,
  upsertDiscoveredService,
} from "@/lib/db/repositories/services";
import type { Database } from "@/lib/db";
import type { ServiceCandidate } from "@/lib/domain/types";
import { persistScanResult, scanResultJobResult } from "@/lib/discovery/persist";
import { scanServer } from "@/lib/discovery";
import type { ExecOptions, ExecResult, LogSink, RemoteExecutor } from "@/lib/ssh/types";

interface ScriptedResult {
  stdout?: string;
  stderr?: string;
  code?: number;
  truncated?: boolean;
}

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

interface CommandRule {
  match: RegExp;
  result: ScriptedResult | ((command: string) => ScriptedResult);
}

interface ExecCall {
  command: string;
  options: ExecOptions | undefined;
}

class FakeExecutor implements RemoteExecutor {
  readonly isRoot = false;
  readonly calls: ExecCall[] = [];
  readonly reads: string[] = [];
  closed = false;

  constructor(
    private readonly rules: CommandRule[],
    private readonly files: Record<string, string> = {},
  ) {}

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    this.calls.push({ command, options });

    const rule = this.rules.find((entry) => entry.match.test(command));
    const result =
      rule === undefined
        ? {}
        : typeof rule.result === "function"
          ? rule.result(command)
          : rule.result;

    return {
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      code: result.code ?? 0,
      ...(result.truncated === true ? { truncated: true } : {}),
    };
  }

  stream(command: string, _sink: LogSink, options?: ExecOptions): Promise<ExecResult> {
    return this.exec(command, options);
  }

  async readFile(remotePath: string): Promise<string> {
    this.reads.push(remotePath);
    const content = this.files[remotePath];
    if (content === undefined) {
      throw new Error(`ENOENT: ${remotePath}`);
    }

    return content;
  }

  close(): void {
    this.closed = true;
  }

  commands(): string[] {
    return this.calls.map((call) => call.command);
  }
}

const noopLog: LogSink = {
  info() {},
  stdout() {},
  stderr() {},
  command() {},
};

function context(executor: RemoteExecutor) {
  const controller = new AbortController();

  return {
    executor,
    isRoot: false,
    arch: "x64",
    log: noopLog,
    timeoutMs: 120_000,
    signal: controller.signal,
  };
}

function composeCandidate(identifier = "demo"): ServiceCandidate {
  return {
    type: "compose",
    name: identifier,
    identifier,
    path: `/srv/${identifier}`,
    config: {
      projectName: identifier,
      configFiles: [`/srv/${identifier}/compose.yml`],
      workdir: `/srv/${identifier}`,
      buildServices: [],
    },
  };
}

function gitCandidate(repoPath: string): ServiceCandidate {
  return {
    type: "git",
    name: "repo",
    identifier: repoPath,
    path: repoPath,
    config: {
      repoPath,
      branch: "main",
      remote: "origin",
      buildCommand: null,
      restartCommand: null,
      restartKind: null,
      systemdUnit: null,
      composeProject: null,
    },
  };
}

describe("scanServer", () => {
  const openDatabases: Database[] = [];

  afterEach(() => {
    for (const db of openDatabases.splice(0)) {
      db.$client.close();
    }
  });

  function database() {
    const db = createTestDb();
    openDatabases.push(db);
    return db;
  }

  function server(db: Database) {
    return createServer(db, {
      name: "vps-1",
      host: "192.0.2.10",
      username: "root",
      keyFile: "id_ed25519",
    });
  }

  it("reports a failed compose step without retrying or closing the session", async () => {
    const executor = new FakeExecutor([
      { match: /docker compose ls --all --format json/, result: { code: 1, stderr: "no plugin" } },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.warnings.join(" ")).toMatch(/compose/i);
    expect(result.candidates).toEqual([]);
    expect(result.coverage.compose).toEqual({ status: "failed" });
    expect(result.coverage.container).toEqual({ status: "complete" });
    expect(result.coverage.systemd).toEqual({ status: "complete" });
    expect(result.coverage.git).toEqual({ status: "complete", roots: ["/srv"] });

    const composeCalls = executor
      .commands()
      .filter((command) => command.includes("docker compose ls"));
    expect(composeCalls).toHaveLength(1);
    expect(executor.closed).toBe(false);
  });

  it("treats malformed command output as a parser failure, not an empty success", async () => {
    const db = database();
    const vps = server(db);
    const composeService = upsertDiscoveredService(db, vps.id, composeCandidate(), 1000).service;
    const containerService = upsertDiscoveredService(
      db,
      vps.id,
      {
        type: "container",
        name: "redis",
        identifier: "redis",
        path: null,
        config: { containerName: "redis", image: "redis:7.2" },
      },
      1000,
    ).service;
    const systemdService = upsertDiscoveredService(
      db,
      vps.id,
      {
        type: "systemd",
        name: "batch.service",
        identifier: "batch.service",
        path: "/opt/jobs",
        config: { unit: "batch.service", repoPath: null, updateCommand: null },
      },
      1000,
    ).service;

    const executor = new FakeExecutor([
      {
        match: /docker compose ls --all --format json/,
        result: { stdout: "{not json" },
      },
      {
        match: /docker ps -a --format/,
        result: { stdout: "not json\n" },
      },
      {
        match: /systemctl list-units --type=service/,
        result: { stdout: "garbage\n" },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.compose).toEqual({ status: "failed" });
    expect(result.coverage.container).toEqual({ status: "partial" });
    expect(result.coverage.systemd).toEqual({ status: "partial" });
    expect(result.warnings.join(" ")).toMatch(/compose.*JSON/i);
    expect(result.warnings.join(" ")).toMatch(/container.*JSON/i);
    expect(result.warnings.join(" ")).toMatch(/systemd.*parsable/i);
    expect(result.candidates).toEqual([]);

    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 0 });
    expect(getService(db, composeService.id).state).toBe("discovered");
    expect(getService(db, containerService.id).state).toBe("discovered");
    expect(getService(db, systemdService.id).state).toBe("discovered");
  });

  it("marks Compose, Docker and systemd partial when parser rows are dropped", async () => {
    const executor = new FakeExecutor(
      [
        {
          match: /docker compose ls --all --format json/,
          result: { stdout: fixture("compose/ls-partial.json") },
        },
        {
          match: /docker compose -p 'demo'.* config --format json/,
          result: {
            stdout: JSON.stringify({
              name: "demo",
              services: { web: { image: "nginx:1.25", build: "." } },
            }),
          },
        },
        { match: /docker ps -a --format/, result: { stdout: fixture("docker/ps-partial.jsonl") } },
        {
          match: /systemctl list-units --type=service/,
          result: { stdout: fixture("systemd/list-units-partial.txt") },
        },
        {
          match: /systemctl show 'valid.service'/,
          result: { stdout: "Id=valid.service\nWorkingDirectory=/opt/jobs\n" },
        },
      ],
      {
        "/etc/os-release": 'NAME="Ubuntu"\nVERSION="24.04 LTS"\n',
        "/srv/app/compose.yml": "services:\n  web:\n    build: .\n",
      },
    );

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.compose?.status).toBe("partial");
    expect(result.coverage.container?.status).toBe("partial");
    expect(result.coverage.systemd?.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/compose.*(drop|malformed|parse)/i);
    expect(result.warnings.join(" ")).toMatch(/container.*(drop|malformed|parse)/i);
    expect(result.warnings.join(" ")).toMatch(/systemd.*(drop|malformed|parse|row)/i);
    expect(
      result.candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`),
    ).toEqual(["compose:demo", "systemd:valid.service", "container:redis"]);
  });

  it("downgrades service coverage when SSH output was truncated", async () => {
    const executor = new FakeExecutor([
      {
        match: /docker compose ls --all --format json/,
        result: {
          stdout: JSON.stringify([
            { Name: "demo", Status: "running(1)", ConfigFiles: ["/srv/app/compose.yml"] },
          ]),
          truncated: true,
        },
      },
      {
        match: /docker compose -p 'demo'.* config --format json/,
        result: {
          stdout: JSON.stringify({
            name: "demo",
            services: { web: { image: "nginx:1.25", build: "." } },
          }),
          truncated: true,
        },
      },
      {
        match: /docker ps -a --format/,
        result: {
          stdout: JSON.stringify({
            ID: "a1",
            Names: "redis",
            Image: "redis:7.2",
            State: "running",
            Labels: "",
          }),
          truncated: true,
        },
      },
      {
        match: /systemctl list-units --type=service/,
        result: { stdout: "batch.service loaded active running Batch\n", truncated: true },
      },
      {
        match: /systemctl show 'batch.service'/,
        result: { stdout: "Id=batch.service\nWorkingDirectory=/opt/jobs\n", truncated: true },
      },
      {
        match: /find '\/srv' -maxdepth 4/,
        result: { stdout: "/srv/app/.git\n", truncated: true },
      },
      {
        match: /git -C '\/srv\/app' status --porcelain=v1 --branch/,
        result: { stdout: "## main...origin/main\n", truncated: true },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.compose?.status).toBe("partial");
    expect(result.coverage.container?.status).toBe("partial");
    expect(result.coverage.systemd?.status).toBe("partial");
    expect(result.coverage.git?.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/truncat/i);
  });

  it("persists a failed compose scan without marking an enabled service missing", async () => {
    const db = database();
    const vps = server(db);
    const enabledCompose = upsertDiscoveredService(db, vps.id, composeCandidate(), 1000).service;
    setServiceState(db, enabledCompose.id, "enabled");

    const executor = new FakeExecutor([
      { match: /docker compose ls --all --format json/, result: { code: 1, stderr: "no plugin" } },
    ]);
    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    const counts = persistScanResult(db, vps.id, result, 3000);

    expect(counts).toEqual({ created: 0, updated: 0, missing: 0 });
    expect(getService(db, enabledCompose.id).state).toBe("enabled");
    expect(getServer(db, vps.id)).toMatchObject({ status: "online", lastSeenAt: 3000 });
  });

  it("scans environment, compose, containers, systemd and git through one executor", async () => {
    const composeLs = JSON.stringify([
      {
        Name: "demo",
        Status: "running(1)",
        ConfigFiles: ["/srv/app/compose.yml"],
      },
    ]);
    const composeConfig = JSON.stringify({
      name: "demo",
      services: {
        web: { image: "nginx:1.25", build: "." },
        db: { image: "postgres:16" },
      },
    });
    const dockerPs = [
      JSON.stringify({
        ID: "c1",
        Names: "demo-web-1",
        Image: "nginx:1.25",
        State: "running",
        Labels: "com.docker.compose.project=demo",
      }),
      JSON.stringify({
        ID: "c2",
        Names: "redis",
        Image: "redis:7.2",
        State: "running",
        Labels: "",
      }),
    ].join("\n");

    const executor = new FakeExecutor(
      [
        { match: /command -v docker$/, result: { stdout: "/usr/bin/docker\n" } },
        {
          match: /docker --version$/,
          result: { stdout: "Docker version 27.1.1, build abcdef\n" },
        },
        {
          match: /docker compose version$/,
          result: { stdout: "Docker Compose version v2.30.0\n" },
        },
        { match: /command -v systemctl$/, result: { stdout: "/usr/bin/systemctl\n" } },
        { match: /command -v apt-get$/, result: { stdout: "/usr/bin/apt-get\n" } },
        { match: /docker compose ls --all --format json/, result: { stdout: composeLs } },
        {
          match: /docker compose -p 'demo'.* config --format json/,
          result: { stdout: composeConfig },
        },
        { match: /docker ps -a --format/, result: { stdout: dockerPs } },
        {
          match: /systemctl list-units --type=service/,
          result: {
            stdout: [
              "demo-api.service loaded active running Demo API",
              "junk.service loaded active running OS Unit",
            ].join("\n"),
          },
        },
        {
          match: /systemctl show 'demo-api.service'/,
          result: {
            stdout: [
              "Id=demo-api.service",
              "WorkingDirectory=/srv/app",
              "ActiveState=active",
              "SubState=running",
              "ExecMainStartTimestamp=Wed 2026-01-14 10:00:00 UTC",
              "FragmentPath=/etc/systemd/system/demo-api.service",
            ].join("\n"),
          },
        },
        {
          match: /systemctl show 'junk.service'/,
          result: {
            stdout: ["Id=junk.service", "WorkingDirectory=/usr/lib/junk"].join("\n"),
          },
        },
        {
          match: /find '\/srv' -maxdepth 4/,
          result: { stdout: "/srv/app/.git\n" },
        },
        {
          match: /git -C '\/srv\/app' status --porcelain=v1 --branch/,
          result: { stdout: "## main...origin/main\n" },
        },
        {
          match: /git -C '\/srv\/app' remote get-url origin/,
          result: { stdout: "git@github.com:example/app.git\n" },
        },
        {
          match: /git -C '\/srv\/app' rev-parse HEAD/,
          result: { stdout: "4f3a2b1c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a\n" },
        },
      ],
      {
        "/etc/os-release": 'NAME="Ubuntu"\nVERSION="24.04 LTS"\n',
        "/srv/app/compose.yml": "services:\n  web:\n    build: .\n",
      },
    );

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.warnings).toEqual([]);
    expect(
      result.candidates.map((candidate) => `${candidate.type}:${candidate.identifier}`),
    ).toEqual(["compose:demo", "container:redis"]);
    expect(
      result.candidates[0]?.type === "compose" && result.candidates[0].config.buildServices,
    ).toEqual(["web"]);
    expect(result.coverage).toEqual({
      compose: { status: "complete" },
      container: { status: "complete" },
      systemd: { status: "complete" },
      git: { status: "complete", roots: ["/srv"] },
    });
    expect(result.environment).toEqual({
      osName: "Ubuntu",
      osVersion: "24.04 LTS",
      dockerVersion: "27.1.1",
      composeVersion: "2.30.0",
      systemdAvailable: true,
      aptAvailable: true,
    });

    for (const command of executor.commands()) {
      expect(command.startsWith("LC_ALL=C ")).toBe(true);
    }
    expect(executor.commands()).toContain(
      "LC_ALL=C docker compose -p 'demo' -f '/srv/app/compose.yml' --project-directory '/srv/app' config --format json",
    );
    for (const call of executor.calls) {
      expect(call.options?.timeoutMs).toBeGreaterThan(0);
      expect(call.options?.timeoutMs).toBeLessThanOrEqual(120_000);
      expect(call.options?.maxBytes).toBeGreaterThan(0);
      expect(call.options?.signal).toBeDefined();
    }

    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(scanResultJobResult(result)).toEqual({
      warnings: result.warnings,
      coverage: result.coverage,
      candidates: result.candidates,
    });
  });

  it("persists environment data, candidates, and complete-coverage missing marks", async () => {
    const db = database();
    const vps = server(db);
    const stale = upsertDiscoveredService(db, vps.id, composeCandidate("stale"), 1000).service;

    const composeLs = JSON.stringify([
      { Name: "demo", Status: "running(1)", ConfigFiles: ["/srv/app/compose.yml"] },
    ]);
    const executor = new FakeExecutor(
      [
        { match: /command -v docker$/, result: { stdout: "/usr/bin/docker\n" } },
        {
          match: /docker --version$/,
          result: { stdout: "Docker version 27.1.1, build abcdef\n" },
        },
        {
          match: /docker compose version$/,
          result: { stdout: "Docker Compose version v2.30.0\n" },
        },
        { match: /command -v systemctl$/, result: { stdout: "/usr/bin/systemctl\n" } },
        { match: /command -v apt-get$/, result: { stdout: "/usr/bin/apt-get\n" } },
        { match: /docker compose ls --all --format json/, result: { stdout: composeLs } },
        {
          match: /docker compose -p 'demo'.* config --format json/,
          result: {
            stdout: JSON.stringify({
              name: "demo",
              services: { web: { image: "nginx:1.25", build: "." } },
            }),
          },
        },
        {
          match: /find '\/srv' -maxdepth 4/,
          result: { stdout: "/srv/app/.git\n" },
        },
        {
          match: /git -C '\/srv\/app' status --porcelain=v1 --branch/,
          result: { stdout: "## main...origin/main\n" },
        },
      ],
      {
        "/etc/os-release": 'NAME="Ubuntu"\nVERSION="24.04 LTS"\n',
        "/srv/app/compose.yml": "services:\n  web:\n    build: .\n",
      },
    );

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });
    const counts = persistScanResult(db, vps.id, result, 3000);

    expect(counts).toEqual({ created: 1, updated: 0, missing: 1 });
    expect(getService(db, stale.id)).toMatchObject({
      state: "missing",
      previousState: "discovered",
    });
    expect(getServer(db, vps.id)).toMatchObject({
      status: "online",
      lastSeenAt: 3000,
      osName: "Ubuntu",
      osVersion: "24.04 LTS",
      dockerVersion: "27.1.1",
      composeVersion: "2.30.0",
      systemdAvailable: true,
      aptAvailable: true,
    });
  });

  it("keeps existing services when a git root fails and reports partial coverage", async () => {
    const db = database();
    const vps = server(db);
    const existing = upsertDiscoveredService(db, vps.id, gitCandidate("/srv/gone"), 1000).service;

    const executor = new FakeExecutor([
      {
        match: /find '\/srv' -maxdepth 4/,
        result: { code: 1, stderr: "find: '/srv': No such file or directory" },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.git?.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/git/i);
    expect(result.warnings.join(" ")).toContain("/srv");

    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 0 });
    expect(getService(db, existing.id)).toMatchObject({
      state: "discovered",
      previousState: null,
    });
  });

  it("marks missing only for complete coverage, never for partial coverage", async () => {
    const db = database();
    const vps = server(db);
    const stale = upsertDiscoveredService(db, vps.id, composeCandidate("stale"), 1000).service;
    setServiceState(db, stale.id, "enabled");

    const executor = new FakeExecutor([]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.compose).toEqual({ status: "complete" });
    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 1 });
    expect(getService(db, stale.id)).toMatchObject({
      state: "missing",
      previousState: "enabled",
    });
  });

  it("fails git coverage when no scan roots are configured", async () => {
    const db = database();
    const vps = server(db);
    const existing = upsertDiscoveredService(db, vps.id, gitCandidate("/srv/gone"), 1000).service;

    const result = await scanServer(context(new FakeExecutor([])), {
      scanRoots: [],
      scanMaxDepth: 4,
    });

    expect(result.coverage.git?.status).toBe("failed");
    expect(result.warnings.join(" ")).toMatch(/git.*root/i);
    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 0 });
    expect(getService(db, existing.id).state).toBe("discovered");
  });

  it("treats an invalid configured git root as partial even when other roots succeed", async () => {
    const db = database();
    const vps = server(db);
    const existing = upsertDiscoveredService(db, vps.id, gitCandidate("/srv/gone"), 1000).service;

    const executor = new FakeExecutor([
      { match: /find '\/srv' -maxdepth 4/, result: { stdout: "/srv/repo/.git\n" } },
      {
        match: /git -C '\/srv\/repo' status --porcelain=v1 --branch/,
        result: { stdout: "## main...origin/main\n" },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv", "relative/path"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.git?.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/invalid scan root/i);
    expect(result.candidates.map((candidate) => candidate.identifier)).toContain("/srv/repo");
    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 0 });
    expect(getService(db, existing.id).state).toBe("discovered");
  });

  it("uses the SFTP/YAML fallback and marks it partial when compose interpolation is unsafe", async () => {
    const db = database();
    const vps = server(db);
    const legacy = upsertDiscoveredService(db, vps.id, composeCandidate("legacy"), 1000).service;
    setServiceState(db, legacy.id, "enabled");

    const executor = new FakeExecutor(
      [
        {
          match: /docker compose ls --all --format json/,
          result: {
            stdout: JSON.stringify([
              { Name: "demo", Status: "running(1)", ConfigFiles: ["/srv/app/compose.yml"] },
            ]),
          },
        },
        {
          match: /docker compose -p 'demo'.* config --format json/,
          result: { code: 1, stderr: "unknown flag: --format" },
        },
      ],
      {
        "/srv/app/compose.yml": [
          "services:",
          "  api:",
          "    build: .",
          "    image: ${REGISTRY}/api:latest",
          "    env_file:",
          "      - .env",
        ].join("\n"),
      },
    );

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.compose?.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/compose/i);
    expect(result.warnings.join(" ")).toMatch(/env_file|interpolation|multiple/i);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      type: "compose",
      identifier: "demo",
      config: { buildServices: ["api"] },
    });

    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 0 });
    expect(getService(db, legacy.id).state).toBe("enabled");
  });

  it("marks a multi-file YAML fallback partial instead of assuming merge semantics", async () => {
    const executor = new FakeExecutor(
      [
        {
          match: /docker compose ls --all --format json/,
          result: {
            stdout: JSON.stringify([
              {
                Name: "demo",
                Status: "running(1)",
                ConfigFiles: ["/srv/app/compose.yml", "/srv/app/compose.override.yml"],
              },
            ]),
          },
        },
        {
          match: /docker compose -p 'demo'.* config --format json/,
          result: { code: 1, stderr: "unsupported" },
        },
      ],
      {
        "/srv/app/compose.yml": "services:\n  api:\n    build: .\n",
        "/srv/app/compose.override.yml": "services:\n  worker:\n    build:\n      context: .\n",
      },
    );

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.compose?.status).toBe("partial");
    expect(result.warnings.join(" ")).toMatch(/multiple config files/i);
    expect(result.candidates[0]).toMatchObject({
      type: "compose",
      config: {
        configFiles: ["/srv/app/compose.yml", "/srv/app/compose.override.yml"],
        workdir: "/srv/app",
        buildServices: ["api", "worker"],
      },
    });
  });

  it("downgrades every coverage type when candidate deduplication throws", async () => {
    const db = database();
    const vps = server(db);
    const existing = upsertDiscoveredService(db, vps.id, composeCandidate(), 1000).service;

    const result = await scanServer(
      context(new FakeExecutor([])),
      { scanRoots: ["/srv"], scanMaxDepth: 4 },
      {
        buildCandidates: () => {
          throw new Error("dedup boom");
        },
      },
    );

    expect(result.candidates).toEqual([]);
    expect(result.coverage.compose?.status).not.toBe("complete");
    expect(result.coverage.container?.status).not.toBe("complete");
    expect(result.coverage.systemd?.status).not.toBe("complete");
    expect(result.coverage.git?.status).not.toBe("complete");
    expect(result.warnings.join(" ")).toMatch(/deduplication failed/i);

    expect(persistScanResult(db, vps.id, result, 3000)).toMatchObject({ missing: 0 });
    expect(getService(db, existing.id).state).toBe("discovered");
  });

  it("discovers a git worktree whose .git is a file", async () => {
    const executor = new FakeExecutor([
      {
        match: /find '\/srv' -maxdepth 4/,
        result: { stdout: "/srv/worktree/.git\n" },
      },
      {
        match: /git -C '\/srv\/worktree' status --porcelain=v1 --branch/,
        result: { stdout: "## feature...origin/feature\nM file.txt\n" },
      },
      {
        match: /git -C '\/srv\/worktree' remote get-url origin/,
        result: { stdout: "https://example.test/repo.git\n" },
      },
      {
        match: /git -C '\/srv\/worktree' rev-parse HEAD/,
        result: { stdout: "1111111111111111111111111111111111111111\n" },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.git).toEqual({ status: "complete", roots: ["/srv"] });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      type: "git",
      identifier: "/srv/worktree",
      path: "/srv/worktree",
      config: {
        repoPath: "/srv/worktree",
        branch: "feature",
        remote: "https://example.test/repo.git",
      },
    });
  });

  it("keeps a standalone systemd unit with a working directory as a candidate", async () => {
    const executor = new FakeExecutor([
      {
        match: /systemctl list-units --type=service/,
        result: { stdout: "batch.service loaded active running Batch jobs\n" },
      },
      {
        match: /systemctl show 'batch.service'/,
        result: {
          stdout: [
            "Id=batch.service",
            "WorkingDirectory=/opt/jobs",
            "ActiveState=active",
            "SubState=running",
          ].join("\n"),
        },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });

    expect(result.coverage.systemd).toEqual({ status: "complete" });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      type: "systemd",
      identifier: "batch.service",
      path: "/opt/jobs",
      config: { unit: "batch.service", repoPath: null, updateCommand: null },
    });
  });

  it("presets the official TorrServer unit without a WorkingDirectory", async () => {
    const executor = new FakeExecutor([
      {
        match: /systemctl list-units --type=service/,
        result: {
          stdout: [
            "torrserver.service loaded active running TorrServer",
            "batch.service loaded active running Batch jobs",
            "orphan.service loaded active running No workdir",
          ].join("\n"),
        },
      },
      {
        match: /systemctl show 'torrserver.service'/,
        result: {
          stdout: [
            "Id=torrserver.service",
            "ActiveState=active",
            "SubState=running",
            "User=root",
            "ExecStart={ path=/opt/torrserver/TorrServer-linux-amd64-gst ; argv[]=/opt/torrserver/TorrServer-linux-amd64-gst ; ignore_errors=no }",
          ].join("\n"),
        },
      },
      {
        match: /systemctl show 'batch.service'/,
        result: {
          stdout: [
            "Id=batch.service",
            "WorkingDirectory=/opt/jobs",
            "ActiveState=active",
            "SubState=running",
          ].join("\n"),
        },
      },
      {
        match: /systemctl show 'orphan.service'/,
        result: {
          stdout: [
            "Id=orphan.service",
            "ActiveState=active",
            "SubState=running",
            "ExecStart={ path=/usr/local/bin/orphan ; argv[]=/usr/local/bin/orphan ; ignore_errors=no }",
          ].join("\n"),
        },
      },
    ]);

    const result = await scanServer(context(executor), {
      scanRoots: ["/srv"],
      scanMaxDepth: 4,
    });
    const torrserver = result.candidates.find(
      (candidate) => candidate.identifier === "torrserver.service",
    );
    const batch = result.candidates.find((candidate) => candidate.identifier === "batch.service");
    const orphan = result.candidates.find((candidate) => candidate.identifier === "orphan.service");

    expect(torrserver).toMatchObject({
      type: "systemd",
      path: "/opt/torrserver",
      config: {
        unit: "torrserver.service",
        repoPath: null,
        versionCommand: "'/opt/torrserver/TorrServer-linux-amd64-gst' --version | awk '{print $2}'",
        latestVersionCommand: expect.stringContaining("api.github.com/repos/YouROK/TorrServer"),
      },
    });
    expect((torrserver?.config as { updateCommand: string }).updateCommand).toContain(
      "--update --silent --root",
    );
    expect(batch).toMatchObject({
      type: "systemd",
      path: "/opt/jobs",
      config: {
        updateCommand: null,
        versionCommand: null,
        latestVersionCommand: null,
      },
    });
    expect(orphan).toBeUndefined();
  });
});

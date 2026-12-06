import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAptSimulation } from "@/lib/discovery/parsers/apt";
import { parseComposeConfig, parseComposeLs } from "@/lib/discovery/parsers/compose";
import { parseDockerPs, parseDockerRepoDigests } from "@/lib/discovery/parsers/docker";
import { parseGitLog, parseGitRevList, parseGitStatus } from "@/lib/discovery/parsers/git";
import { parseOsRelease } from "@/lib/discovery/parsers/os-release";
import { parseSystemctlShow, parseSystemctlUnits } from "@/lib/discovery/parsers/systemd";

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

describe("parseOsRelease", () => {
  it("parses the exact NAME and VERSION values from os-release", () => {
    expect(parseOsRelease('NAME="Ubuntu"\nVERSION="24.04 LTS"')).toEqual({
      name: "Ubuntu",
      version: "24.04 LTS",
    });
  });

  it("parses a real Ubuntu os-release fixture without leaking PRETTY_NAME", () => {
    expect(parseOsRelease(fixture("os-release/ubuntu-24.04.txt"))).toEqual({
      name: "Ubuntu",
      version: "24.04.2 LTS (Noble Numbat)",
    });
  });

  it("supports unquoted values and falls back to ID and VERSION_ID", () => {
    expect(parseOsRelease("NAME=Alpine\nID=alpine\nVERSION_ID=3.20.3\n")).toEqual({
      name: "Alpine",
      version: "3.20.3",
    });
  });

  it("returns empty values for empty, malformed, or comment-only input", () => {
    expect(parseOsRelease("")).toEqual({ name: "", version: "" });
    expect(parseOsRelease("# NAME=ignored\nnot a key value pair\n")).toEqual({
      name: "",
      version: "",
    });
  });
});

describe("parseComposeLs", () => {
  it("parses real docker compose ls output and derives workdir from the first config file", () => {
    expect(parseComposeLs(fixture("compose/ls.json"))).toEqual([
      {
        name: "demo",
        status: "running(2)",
        configFiles: ["/srv/demo/compose.yml", "/srv/demo/compose.override.yml"],
        workdir: "/srv/demo",
      },
      {
        name: "edge-api",
        status: "exited(1)",
        configFiles: ["/opt/edge api/docker-compose.yaml"],
        workdir: "/opt/edge api",
      },
    ]);
  });

  it("accepts ConfigFiles already represented as a JSON array", () => {
    const json = JSON.stringify([
      {
        Name: "array-config",
        Status: "running(1)",
        ConfigFiles: ["/srv/array/compose.yaml"],
      },
    ]);

    expect(parseComposeLs(json)).toEqual([
      {
        name: "array-config",
        status: "running(1)",
        configFiles: ["/srv/array/compose.yaml"],
        workdir: "/srv/array",
      },
    ]);
  });

  it("returns an empty list for empty, malformed, or non-array JSON", () => {
    expect(parseComposeLs("")).toEqual([]);
    expect(parseComposeLs("{not json")).toEqual([]);
    expect(parseComposeLs('{"Name":"not-an-array"}')).toEqual([]);
    expect(parseComposeLs("[]")).toEqual([]);
  });
});

describe("parseComposeConfig", () => {
  it("extracts services, build services, and images from a real compose config", () => {
    expect(parseComposeConfig(fixture("compose/config.json"))).toEqual({
      name: "demo",
      services: [
        { name: "web", image: "nginx:1.25", build: false },
        { name: "api", image: "demo-api:latest", build: true },
        { name: "worker", image: null, build: true },
      ],
      buildServices: ["api", "worker"],
      images: ["nginx:1.25", "demo-api:latest"],
    });
  });

  it("deduplicates repeated images while preserving order", () => {
    const json = JSON.stringify({
      services: {
        a: { image: "shared:1" },
        b: { image: "shared:1" },
        c: { image: "other:2" },
      },
    });

    expect(parseComposeConfig(json).images).toEqual(["shared:1", "other:2"]);
  });

  it("returns an empty config for empty, malformed, or service-less JSON", () => {
    const empty = { name: null, services: [], buildServices: [], images: [] };

    expect(parseComposeConfig("")).toEqual(empty);
    expect(parseComposeConfig("{not json")).toEqual(empty);
    expect(parseComposeConfig('{"name":"demo"}')).toEqual({ ...empty, name: "demo" });
    expect(parseComposeConfig("[]")).toEqual(empty);
  });
});

describe("parseDockerPs", () => {
  it("parses real docker ps --format '{{json .}}' lines and compose labels", () => {
    expect(parseDockerPs(fixture("docker/ps.jsonl"))).toEqual([
      {
        id: "a1b2c3d4e5f6",
        name: "demo-web-1",
        image: "nginx:1.25",
        state: "running",
        composeProject: "demo",
      },
      {
        id: "f6e5d4c3b2a1",
        name: "legacy-api",
        image: "ghcr.io/example/api:2.1.0",
        state: "exited",
        composeProject: null,
      },
      {
        id: "0123456789ab",
        name: "cache",
        image: "redis:7.2",
        state: "running",
        composeProject: null,
      },
    ]);
  });

  it("skips malformed lines and empty input", () => {
    expect(parseDockerPs("")).toEqual([]);
    expect(
      parseDockerPs(['{"ID":"abc","Names":"ok","Image":"img:1","State":"running"}', "{bad"]),
    ).toEqual([
      {
        id: "abc",
        name: "ok",
        image: "img:1",
        state: "running",
        composeProject: null,
      },
    ]);
  });
});

describe("parseSystemctlUnits", () => {
  it("parses list-units output and skips the footer", () => {
    expect(parseSystemctlUnits(fixture("systemd/list-units.txt"))).toEqual([
      {
        unit: "nginx.service",
        load: "loaded",
        active: "active",
        sub: "running",
        description: "A high performance web server and a reverse proxy server",
      },
      {
        unit: "demo-api.service",
        load: "loaded",
        active: "active",
        sub: "running",
        description: "Demo API",
      },
      {
        unit: "postgresql@16-main.service",
        load: "loaded",
        active: "active",
        sub: "running",
        description: "PostgreSQL Cluster 16-main",
      },
      {
        unit: "cron.service",
        load: "loaded",
        active: "active",
        sub: "exited",
        description: "Periodic Command Scheduler",
      },
    ]);
  });

  it("returns an empty list for empty or legend-only output", () => {
    expect(parseSystemctlUnits("")).toEqual([]);
    expect(parseSystemctlUnits("0 loaded units listed.\n")).toEqual([]);
  });
});

describe("parseSystemctlShow", () => {
  it("parses property lines from systemctl show", () => {
    expect(parseSystemctlShow(fixture("systemd/show.txt"))).toEqual({
      id: "demo-api.service",
      workingDirectory: "/srv/demo",
      activeState: "active",
      subState: "running",
      execMainStartTimestamp: "Wed 2026-01-14 10:00:00 UTC",
      fragmentPath: "/etc/systemd/system/demo-api.service",
      execStart: "/srv/demo/bin/demo-api",
      user: "demo",
    });
  });

  it("parses ExecStart paths and User, treating absent values as null", () => {
    expect(
      parseSystemctlShow(
        [
          "ExecStart={ path=/opt/torrserver/TorrServer-linux-amd64 ; argv[]=/opt/torrserver/TorrServer-linux-amd64 --port 8090 ; ignore_errors=no }",
          "User=root",
        ].join("\n"),
      ),
    ).toMatchObject({
      execStart: "/opt/torrserver/TorrServer-linux-amd64",
      user: "root",
    });

    expect(parseSystemctlShow("Id=api.service\nUser=\nExecStart=\n")).toMatchObject({
      execStart: null,
      user: null,
    });
  });

  it("falls back to a plain ExecStart executable token", () => {
    expect(parseSystemctlShow("ExecStart=/opt/app/bin --flag\n").execStart).toBe("/opt/app/bin");
    expect(parseSystemctlShow('ExecStart="/opt/app/my bin" --flag\n').execStart).toBe(
      "/opt/app/my bin",
    );
    expect(parseSystemctlShow("ExecStart={ argv[]=/opt/app/bin --flag }\n").execStart).toBeNull();
  });

  it("returns null fields for empty input and empty property values", () => {
    expect(parseSystemctlShow("")).toEqual({
      id: null,
      workingDirectory: null,
      activeState: null,
      subState: null,
      execMainStartTimestamp: null,
      fragmentPath: null,
      execStart: null,
      user: null,
    });
    expect(parseSystemctlShow("WorkingDirectory=\nActiveState=active\n").workingDirectory).toBe(
      null,
    );
  });
});

describe("parseGitStatus", () => {
  it("parses a dirty branch with upstream divergence markers", () => {
    expect(parseGitStatus(fixture("git/status-porcelain.txt"))).toEqual({
      branch: "main",
      dirty: true,
    });
  });

  it("reports a clean branch", () => {
    expect(parseGitStatus("## main...origin/main\n")).toEqual({
      branch: "main",
      dirty: false,
    });
  });

  it("handles detached HEAD and a branch without commits", () => {
    expect(parseGitStatus("## HEAD (no branch)\n")).toEqual({ branch: null, dirty: false });
    expect(parseGitStatus("## No commits yet on main\n?? README.md\n")).toEqual({
      branch: "main",
      dirty: true,
    });
  });

  it("returns null branch and clean state for empty input", () => {
    expect(parseGitStatus("")).toEqual({ branch: null, dirty: false });
  });
});

describe("parseGitRevList", () => {
  it("parses ahead/behind counts from rev-list", () => {
    expect(parseGitRevList("0\t3\n")).toEqual({ ahead: 0, behind: 3 });
    expect(parseGitRevList(fixture("git/rev-list.txt"))).toEqual({ ahead: 1, behind: 2 });
  });

  it("returns zero counts for empty or malformed output", () => {
    expect(parseGitRevList("")).toEqual({ ahead: 0, behind: 0 });
    expect(parseGitRevList("not numbers")).toEqual({ ahead: 0, behind: 0 });
  });
});

describe("parseGitLog", () => {
  it("parses the latest commit from git log output", () => {
    expect(parseGitLog(fixture("git/log.txt"))).toEqual({
      hash: "4f3a2b1c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a",
      subject: "feat: add discovery parsers",
      date: "2026-01-15 09:30:00 +0000",
    });
  });

  it("supports a tab-separated hash and subject", () => {
    expect(parseGitLog("abc123\tfix: quoted output\n")).toEqual({
      hash: "abc123",
      subject: "fix: quoted output",
      date: null,
    });
  });

  it("returns null for empty output", () => {
    expect(parseGitLog("")).toBeNull();
  });
});

describe("parseAptSimulation", () => {
  it("parses the exact apt simulation row from the brief", () => {
    expect(parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable [amd64])")).toEqual([
      { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: false },
    ]);
  });

  it("parses a real simulation and flags security updates", () => {
    expect(parseAptSimulation(fixture("apt/simulation.txt"))).toEqual([
      {
        package: "curl",
        currentVersion: "8.5.0-2ubuntu10.6",
        newVersion: "8.5.0-2ubuntu10.7",
        isSecurity: false,
      },
      {
        package: "libssl3",
        currentVersion: "3.0.13-0ubuntu3.4",
        newVersion: "3.0.13-0ubuntu3.5",
        isSecurity: true,
      },
      {
        package: "tzdata",
        currentVersion: "2024a-2ubuntu1",
        newVersion: "2024b-0ubuntu0.24.04",
        isSecurity: false,
      },
    ]);
  });

  it("returns an empty list for empty or malformed output", () => {
    expect(parseAptSimulation("")).toEqual([]);
    expect(parseAptSimulation("Conf curl (8.6.0 Debian:12.5/stable [amd64])\n")).toEqual([]);
  });

  it("skips new-install rows that do not have a current version", () => {
    expect(parseAptSimulation("Inst newdep (1.2.3 Debian:12.5/stable [amd64])\n")).toEqual([]);
    expect(parseAptSimulation("Inst empty [] (1.2.3 Debian:12.5/stable [amd64])\n")).toEqual([]);
    expect(
      parseAptSimulation(
        [
          "Inst curl [8.5.0] (8.6.0 Debian:12.5/stable [amd64])",
          "Inst newdep (1.2.3 Debian:12.5/stable [amd64])",
        ].join("\n"),
      ),
    ).toEqual([
      { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: false },
    ]);
  });
});

describe("parseDockerRepoDigests", () => {
  it("extracts digest values from docker image inspect RepoDigests", () => {
    expect(parseDockerRepoDigests(fixture("docker/repo-digests.json"))).toEqual([
      "sha256:indexdigest",
      "sha256:otherdigest",
    ]);
  });

  it("accepts bare digests and returns [] for malformed input", () => {
    expect(parseDockerRepoDigests('["sha256:bare"]')).toEqual(["sha256:bare"]);
    expect(parseDockerRepoDigests("")).toEqual([]);
    expect(parseDockerRepoDigests("{bad")).toEqual([]);
  });
});

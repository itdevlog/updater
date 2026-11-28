import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseAptSimulation } from "@/lib/discovery/parsers/apt";
import { parseComposeConfig, parseComposeLs } from "@/lib/discovery/parsers/compose";
import {
  parseDockerManifest,
  parseDockerPs,
  parseDockerRepoDigests,
} from "@/lib/discovery/parsers/docker";
import { parseGitLog, parseGitRevList, parseGitStatus } from "@/lib/discovery/parsers/git";
import { parseOsRelease } from "@/lib/discovery/parsers/os-release";
import { parseSystemctlShow, parseSystemctlUnits } from "@/lib/discovery/parsers/systemd";
import { UpdaterError } from "@/lib/errors";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), "utf8");
}

function jsonFixture(name: string): unknown {
  return JSON.parse(fixture(name)) as unknown;
}

describe("parseOsRelease", () => {
  it("parses quoted key/value pairs", () => {
    expect(parseOsRelease('NAME="Ubuntu"\nVERSION="24.04 LTS"')).toEqual({
      name: "Ubuntu",
      version: "24.04 LTS",
    });
  });

  it("parses a real os-release file and ignores comments", () => {
    expect(parseOsRelease(fixture("os-release.txt"))).toEqual({
      name: "Ubuntu",
      version: "24.04.1 LTS (Noble Numbat)",
    });
  });

  it("falls back to PRETTY_NAME/VERSION_ID and unquotes values", () => {
    expect(parseOsRelease("PRETTY_NAME='Debian GNU/Linux 12 (bookworm)'\nVERSION_ID=12\n")).toEqual(
      {
        name: "Debian GNU/Linux 12 (bookworm)",
        version: "12",
      },
    );
    expect(parseOsRelease('NAME=""\nPRETTY_NAME="Debian"\nVERSION=""\nVERSION_ID=12\n')).toEqual({
      name: "Debian",
      version: "12",
    });
  });

  it("unescapes double-quoted values", () => {
    expect(parseOsRelease('NAME="A \\"quoted\\" name"\nVERSION="1\\\\2"')).toEqual({
      name: 'A "quoted" name',
      version: "1\\2",
    });
  });

  it("returns nulls for empty or malformed input", () => {
    expect(parseOsRelease("")).toEqual({ name: null, version: null });
    expect(parseOsRelease("# comment only\nnot a pair\n")).toEqual({
      name: null,
      version: null,
    });
  });
});

describe("parseComposeLs", () => {
  it("parses projects and splits ConfigFiles", () => {
    expect(parseComposeLs(fixture("compose-ls.json"))).toEqual([
      { name: "demo", status: "running(2)", configFiles: ["/srv/demo/compose.yml"] },
      {
        name: "stack",
        status: "exited(1)",
        configFiles: ["/opt/stack/docker-compose.yml", "/opt/stack/override.yml"],
      },
    ]);
  });

  it("accepts already parsed JSON and empty output", () => {
    expect(parseComposeLs(jsonFixture("compose-ls.json"))).toHaveLength(2);
    expect(parseComposeLs("")).toEqual([]);
    expect(parseComposeLs("  \n")).toEqual([]);
  });

  it("rejects malformed JSON and unexpected shapes", () => {
    expect(() => parseComposeLs("not json")).toThrow(UpdaterError);
    expect(() => parseComposeLs("{}")).toThrow(UpdaterError);
  });
});

describe("parseComposeConfig", () => {
  it("extracts service images and build flags", () => {
    expect(parseComposeConfig(fixture("compose-config.json"))).toEqual({
      name: "demo",
      services: [
        { name: "web", image: "demo-web", build: true },
        { name: "db", image: "postgres:16", build: false },
      ],
    });
  });

  it("supports a string build context", () => {
    expect(parseComposeConfig('{"services":{"app":{"build":"./app"}}}')).toEqual({
      name: null,
      services: [{ name: "app", image: null, build: true }],
    });
  });

  it("returns no services for empty output", () => {
    expect(parseComposeConfig("")).toEqual({ name: null, services: [] });
    expect(parseComposeConfig('{"name":"demo"}')).toEqual({ name: "demo", services: [] });
  });

  it("rejects malformed JSON", () => {
    expect(() => parseComposeConfig("nope")).toThrow(UpdaterError);
  });
});

describe("parseDockerPs", () => {
  it("parses JSON lines and compose labels", () => {
    const containers = parseDockerPs(fixture("docker-ps.jsonl"));

    expect(containers).toHaveLength(2);
    expect(containers[0]).toEqual({
      id: "abc123",
      name: "demo-web-1",
      image: "demo-web:latest",
      state: "running",
      status: "Up 2 hours",
      labels: {
        "com.docker.compose.project": "demo",
        "com.docker.compose.service": "web",
      },
      composeProject: "demo",
      composeService: "web",
    });
    expect(containers[1].composeProject).toBeNull();
    expect(containers[1].composeService).toBeNull();
    expect(containers[1].labels).toEqual({});
  });

  it("accepts arrays of lines, blank lines, and empty output", () => {
    const line = '{"ID":"a1","Names":"/api","Image":"api:1","State":"running"}';
    expect(parseDockerPs([line, ""])).toHaveLength(1);
    expect(parseDockerPs("")).toEqual([]);
  });

  it("rejects malformed lines", () => {
    expect(() => parseDockerPs("not json")).toThrow(UpdaterError);
  });
});

describe("parseSystemctlUnits", () => {
  it("parses list-units rows with descriptions", () => {
    expect(parseSystemctlUnits(fixture("systemctl-units.txt"))).toEqual([
      {
        unit: "nginx.service",
        load: "loaded",
        active: "active",
        sub: "running",
        description: "A high performance web server",
        fragmentPath: null,
        workingDirectory: null,
        execStart: null,
      },
      {
        unit: "api.service",
        load: "loaded",
        active: "active",
        sub: "running",
        description: "Demo API",
        fragmentPath: null,
        workingDirectory: null,
        execStart: null,
      },
      {
        unit: "broken.service",
        load: "loaded",
        active: "failed",
        sub: "failed",
        description: "Broken unit",
        fragmentPath: null,
        workingDirectory: null,
        execStart: null,
      },
    ]);
  });

  it("ignores legends, blank lines and malformed rows", () => {
    expect(
      parseSystemctlUnits(
        "UNIT LOAD ACTIVE SUB DESCRIPTION\n\n  nginx.service loaded active running Nginx\nshort row\n",
      ),
    ).toHaveLength(1);
    expect(parseSystemctlUnits("")).toEqual([]);
  });
});

describe("parseSystemctlShow", () => {
  it("parses multiple property blocks", () => {
    const units = parseSystemctlShow(fixture("systemctl-show.txt"));

    expect(units).toHaveLength(2);
    expect(units[0]).toMatchObject({
      unit: "api.service",
      fragmentPath: "/etc/systemd/system/api.service",
      workingDirectory: "/srv/api",
    });
    expect(units[0].execStart).toContain("argv[]=/usr/bin/node");
    expect(units[1]).toMatchObject({
      unit: "nginx.service",
      fragmentPath: "/usr/lib/systemd/system/nginx.service",
      workingDirectory: null,
      execStart: null,
    });
  });

  it("returns an empty list for empty output", () => {
    expect(parseSystemctlShow("")).toEqual([]);
  });
});

describe("parseGitStatus", () => {
  it("parses branch, upstream, ahead/behind and dirty entries", () => {
    expect(parseGitStatus(fixture("git-status.txt"))).toEqual({
      branch: "main",
      upstream: "origin/main",
      ahead: 1,
      behind: 2,
      dirty: true,
      entries: [" M src/app.ts", "?? notes.txt"],
    });
  });

  it("handles detached HEAD, missing upstream and no commits", () => {
    expect(parseGitStatus("## HEAD (no branch)\n")).toEqual({
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      dirty: false,
      entries: [],
    });
    expect(parseGitStatus("## main\n")).toMatchObject({ branch: "main", upstream: null });
    expect(parseGitStatus("## No commits yet on main\n")).toMatchObject({
      branch: "main",
      upstream: null,
    });
    expect(parseGitStatus("## main...origin/main [gone]\n")).toMatchObject({
      branch: "main",
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
    });
  });

  it("treats only non-header lines as dirty", () => {
    expect(parseGitStatus("## main...origin/main\n")).toMatchObject({
      dirty: false,
      entries: [],
    });
  });

  it("returns an empty status for empty input", () => {
    expect(parseGitStatus("")).toEqual({
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      dirty: false,
      entries: [],
    });
  });
});

describe("parseGitRevList", () => {
  it("parses tab- and space-separated counts", () => {
    expect(parseGitRevList("0\t3\n")).toEqual({ ahead: 0, behind: 3 });
    expect(parseGitRevList("  12   4 \n")).toEqual({ ahead: 12, behind: 4 });
  });

  it("rejects empty, incomplete, non-numeric, negative and extra fields", () => {
    for (const input of ["", " \n", "1", "1\t2\t3", "a\tb", "-1\t2", "1.5\t2"]) {
      expect(() => parseGitRevList(input)).toThrow(UpdaterError);
    }
  });
});

describe("parseGitLog", () => {
  it("parses hash/subject rows split by a tab", () => {
    expect(parseGitLog("abc123\tFix bug\n\ndef456\tAdd feature\n")).toEqual([
      { hash: "abc123", subject: "Fix bug" },
      { hash: "def456", subject: "Add feature" },
    ]);
  });

  it("falls back to the first whitespace separator", () => {
    expect(parseGitLog("abc123 Fix without tab\n")).toEqual([
      { hash: "abc123", subject: "Fix without tab" },
    ]);
  });

  it("returns an empty list for empty input", () => {
    expect(parseGitLog("")).toEqual([]);
  });
});

describe("parseAptSimulation", () => {
  it("parses the brief example", () => {
    expect(parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable [amd64])")).toEqual([
      { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: false },
    ]);
  });

  it("parses a real simulation with security sources and arch qualifiers", () => {
    expect(parseAptSimulation(fixture("apt-simulation.txt"))).toEqual([
      {
        package: "curl",
        currentVersion: "8.5.0-2ubuntu10.1",
        newVersion: "8.5.0-2ubuntu10.6",
        isSecurity: false,
      },
      {
        package: "libc6:amd64",
        currentVersion: "2.39-0ubuntu8.3",
        newVersion: "2.39-0ubuntu8.5",
        isSecurity: true,
      },
      {
        package: "openssl",
        currentVersion: "3.0.13-1~deb12u1",
        newVersion: "3.0.13-1~deb12u2",
        isSecurity: true,
      },
      {
        package: "perl",
        currentVersion: "5.36.0-7+deb12u3",
        newVersion: "5.36.0-7+deb12u3",
        isSecurity: true,
      },
      {
        package: "tar",
        currentVersion: "1.34+dfsg-1",
        newVersion: "1.34+dfsg-1.1",
        isSecurity: false,
      },
    ]);
  });

  it("parses trailing annotations after the closing parenthesis", () => {
    expect(
      parseAptSimulation("Inst perl [5.36.0-7] (5.37.0 Debian:12/stable [amd64]) [perl:amd64 ]"),
    ).toEqual([
      {
        package: "perl",
        currentVersion: "5.36.0-7",
        newVersion: "5.37.0",
        isSecurity: false,
      },
    ]);
  });

  it("throws instead of silently skipping an unparseable Inst line", () => {
    for (const input of [
      "Inst broken",
      "Inst broken [1.0 (2.0 Debian:12/stable [amd64])",
      "Inst broken (2.0 Debian:12/stable [amd64]",
    ]) {
      expect(() => parseAptSimulation(input)).toThrow(UpdaterError);
    }
  });

  it("supports new packages without a current version", () => {
    expect(parseAptSimulation("Inst newpkg (1.0 Debian:12.5/stable [amd64])")).toEqual([
      { package: "newpkg", currentVersion: null, newVersion: "1.0", isSecurity: false },
    ]);
  });

  it("ignores non-Inst lines and empty input", () => {
    expect(
      parseAptSimulation("Conf curl (8.6.0 Debian:12.5/stable [amd64])\nRemv old [1.0]\n"),
    ).toEqual([]);
    expect(parseAptSimulation("")).toEqual([]);
  });
});

describe("parseDockerRepoDigests", () => {
  it("extracts bare digests from RepoDigests arrays", () => {
    expect(parseDockerRepoDigests('["nginx@sha256:aaa","nginx@sha256:bbb"]')).toEqual([
      "sha256:aaa",
      "sha256:bbb",
    ]);
  });

  it("deduplicates digests", () => {
    expect(parseDockerRepoDigests('["nginx@sha256:aaa","nginx@sha256:aaa"]')).toEqual([
      "sha256:aaa",
    ]);
  });

  it("supports inspect objects and multiple JSON lines", () => {
    expect(
      parseDockerRepoDigests('[{"RepoTags":["nginx:latest"],"RepoDigests":["nginx@sha256:aaa"]}]'),
    ).toEqual(["sha256:aaa"]);
    expect(parseDockerRepoDigests('["nginx@sha256:aaa"]\n["redis@sha256:bbb"]\n')).toEqual([
      "sha256:aaa",
      "sha256:bbb",
    ]);
  });

  it("returns an empty list for empty output", () => {
    expect(parseDockerRepoDigests("")).toEqual([]);
    expect(parseDockerRepoDigests("[]")).toEqual([]);
  });

  it("rejects malformed JSON", () => {
    expect(() => parseDockerRepoDigests("nope")).toThrow(UpdaterError);
  });
});

describe("parseDockerManifest", () => {
  it("selects the requested architecture from a multi-arch array", () => {
    const multi = jsonFixture("docker-manifest-multi-arch.json");

    expect(parseDockerManifest(multi, "amd64")).toEqual({
      digest: "sha256:amd64digest",
      configDigest: "sha256:amd64config",
      architecture: "amd64",
      os: "linux",
    });
    expect(parseDockerManifest(multi, "arm64")?.digest).toBe("sha256:arm64digest");
    expect(parseDockerManifest(multi, "arm")?.digest).toBe("sha256:armv7digest");
  });

  it("returns null for an unknown architecture", () => {
    expect(
      parseDockerManifest(jsonFixture("docker-manifest-multi-arch.json"), "riscv64"),
    ).toBeNull();
  });

  it("uses the digest of a single manifest", () => {
    expect(parseDockerManifest(jsonFixture("docker-manifest-single.json"), "amd64")).toEqual({
      digest: "sha256:singledigest",
      configDigest: null,
      architecture: "amd64",
      os: "linux",
    });
    expect(parseDockerManifest(jsonFixture("docker-manifest-single.json"), "arm64")?.digest).toBe(
      "sha256:singledigest",
    );
  });

  it("supports an OCI index with a manifests array", () => {
    const index = {
      manifests: [
        { digest: "sha256:index-amd64", platform: { architecture: "amd64", os: "linux" } },
        { digest: "sha256:index-arm64", platform: { architecture: "arm64", os: "linux" } },
      ],
    };

    expect(parseDockerManifest(index, "arm64")?.digest).toBe("sha256:index-arm64");
    expect(parseDockerManifest(index, "ppc64le")).toBeNull();
  });

  it("accepts raw JSON text and returns null for empty output", () => {
    expect(parseDockerManifest(fixture("docker-manifest-multi-arch.json"), "amd64")?.digest).toBe(
      "sha256:amd64digest",
    );
    expect(parseDockerManifest("", "amd64")).toBeNull();
  });

  it("rejects malformed JSON", () => {
    expect(() => parseDockerManifest("not json", "amd64")).toThrow(UpdaterError);
  });
});

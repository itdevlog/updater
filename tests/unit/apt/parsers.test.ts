import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isAptLockError, parseAptSimulation } from "@/lib/apt/parsers";
import { parseAptSimulation as canonicalParseAptSimulation } from "@/lib/discovery/parsers/apt";

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

describe("apt parsers", () => {
  it("re-exports the canonical apt simulation parser without duplicating it", () => {
    expect(parseAptSimulation).toBe(canonicalParseAptSimulation);
  });

  it("parses the brief row and flags a security source", () => {
    expect(
      parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])"),
    ).toEqual([
      {
        package: "curl",
        currentVersion: "8.5.0",
        newVersion: "8.6.0",
        isSecurity: true,
      },
    ]);
  });

  it("parses a real simulation fixture, including security updates", () => {
    const packages = parseAptSimulation(fixture("apt/simulation.txt"));

    expect(packages).toHaveLength(3);
    expect(packages[1]).toEqual({
      package: "libssl3",
      currentVersion: "3.0.13-0ubuntu3.4",
      newVersion: "3.0.13-0ubuntu3.5",
      isSecurity: true,
    });
    expect(packages[0]?.isSecurity).toBe(false);
    expect(packages[2]?.isSecurity).toBe(false);
  });

  it("detects apt/dpkg front-end lock failures", () => {
    expect(
      isAptLockError(
        "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 42 (apt-get)",
      ),
    ).toBe(true);
    expect(isAptLockError("E: Unable to acquire the dpkg frontend lock")).toBe(true);
    expect(isAptLockError("E: Failed to fetch http://example.test")).toBe(false);
    expect(isAptLockError("")).toBe(false);
  });
});

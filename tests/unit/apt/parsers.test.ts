import { describe, expect, it } from "vitest";

import { parseAptSimulation } from "@/lib/apt/parsers";
import { UpdaterError } from "@/lib/errors";

describe("parseAptSimulation", () => {
  it("parses the brief example and marks a security source", () => {
    expect(
      parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])"),
    ).toEqual([
      { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: true },
    ]);
  });

  it("parses trailing annotations after the closing parenthesis", () => {
    expect(parseAptSimulation("Inst curl [8.5.0] (8.6.0 Debian:12.5/stable [amd64]) []")).toEqual([
      { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: false },
    ]);

    expect(
      parseAptSimulation("Inst perl [5.36.0-7] (5.37.0 Debian:12/stable [amd64]) [perl:amd64 ]"),
    ).toEqual([
      { package: "perl", currentVersion: "5.36.0-7", newVersion: "5.37.0", isSecurity: false },
    ]);
  });

  it("detects security sources by the -security suffix", () => {
    expect(
      parseAptSimulation(
        "Inst libc6 [2.39-0ubuntu8.3] (2.39-0ubuntu8.5 Ubuntu:24.04/noble-security [amd64])",
      ),
    ).toEqual([
      {
        package: "libc6",
        currentVersion: "2.39-0ubuntu8.3",
        newVersion: "2.39-0ubuntu8.5",
        isSecurity: true,
      },
    ]);
  });

  it("supports new packages without a current version", () => {
    expect(parseAptSimulation("Inst newpkg (1.0 Debian:12.5/stable [amd64])")).toEqual([
      { package: "newpkg", currentVersion: null, newVersion: "1.0", isSecurity: false },
    ]);
  });

  it("ignores non-Inst lines", () => {
    expect(
      parseAptSimulation("Conf curl (8.6.0 Debian:12.5/stable [amd64])\nRemv old [1.0]\n"),
    ).toEqual([]);
    expect(parseAptSimulation("")).toEqual([]);
  });

  it("throws instead of silently skipping an unparseable Inst line", () => {
    expect(() => parseAptSimulation("Inst broken")).toThrow(UpdaterError);
  });
});

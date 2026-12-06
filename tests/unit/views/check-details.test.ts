import { describe, expect, it } from "vitest";
import { summarizeCheckDetails } from "@/lib/views/check-details";
import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

describe("summarizeCheckDetails", () => {
  it("projects git stats, commits and image digests from persisted details", () => {
    const summary = summarizeCheckDetails(
      JSON.stringify({
        repoPath: "/srv/repo",
        branch: "main",
        ahead: 1,
        behind: 2,
        dirty: false,
        commits: [{ hash: "abc123", subject: "fix build", date: "2026-01-01" }],
        images: [
          {
            image: "nginx:1.25",
            status: "update_available",
            localDigest: "sha256:old",
            remoteDigest: "sha256:new",
            remoteKind: "index",
          },
        ],
        warnings: ["snapshot partial"],
      }),
    );

    expect(summary.entries).toEqual(
      expect.arrayContaining([
        { labelKey: "serviceDetail.checks.detail.repoPath", value: "/srv/repo" },
        { labelKey: "serviceDetail.checks.detail.branch", value: "main" },
        { labelKey: "serviceDetail.checks.detail.ahead", value: "1" },
        { labelKey: "serviceDetail.checks.detail.behind", value: "2" },
      ]),
    );
    expect(summary.commits).toEqual([{ hash: "abc123", subject: "fix build", date: "2026-01-01" }]);
    expect(summary.images[0]).toMatchObject({
      image: "nginx:1.25",
      localDigest: "sha256:old",
      remoteDigest: "sha256:new",
    });
    expect(summary.warnings).toEqual(["snapshot partial"]);
  });

  it("flattens a nested git detail object used by systemd services", () => {
    const summary = summarizeCheckDetails(
      JSON.stringify({
        unit: "api.service",
        activeState: "active",
        git: { branch: "main", ahead: 0, behind: 0, dirty: true },
      }),
    );

    expect(summary.entries).toEqual(
      expect.arrayContaining([
        { labelKey: "serviceDetail.checks.detail.unit", value: "api.service" },
        { labelKey: "serviceDetail.checks.detail.branch", value: "main" },
        { labelKey: "serviceDetail.checks.detail.dirty", value: "true" },
      ]),
    );
  });

  it("localizes standalone version details", () => {
    const summary = summarizeCheckDetails(
      JSON.stringify({
        installedVersion: "MatriX.148",
        latestVersion: "MatriX.149",
        versionCommandPresent: true,
        latestVersionCommandPresent: true,
      }),
    );

    expect(summary.entries).toEqual([
      {
        labelKey: "serviceDetail.checks.detail.installedVersion",
        value: "MatriX.148",
      },
      {
        labelKey: "serviceDetail.checks.detail.latestVersion",
        value: "MatriX.149",
      },
      {
        labelKey: "serviceDetail.checks.detail.versionCommandPresent",
        value: "true",
      },
      {
        labelKey: "serviceDetail.checks.detail.latestVersionCommandPresent",
        value: "true",
      },
    ]);
  });

  it("does not throw on malformed stored JSON", () => {
    expect(summarizeCheckDetails("{not json")).toEqual({
      entries: [],
      commits: [],
      images: [],
      warnings: [],
      raw: null,
    });
  });

  it("provides RU/EN labels for every known detail field", () => {
    const keys = [
      "serviceDetail.checks.detail.repoPath",
      "serviceDetail.checks.detail.branch",
      "serviceDetail.checks.detail.ahead",
      "serviceDetail.checks.detail.behind",
      "serviceDetail.checks.detail.dirty",
      "serviceDetail.checks.detail.arch",
      "serviceDetail.checks.detail.unit",
      "serviceDetail.checks.detail.activeState",
      "serviceDetail.checks.detail.subState",
      "serviceDetail.checks.detail.execMainStartTimestamp",
      "serviceDetail.checks.detail.updateCommandPresent",
      "serviceDetail.checks.detail.installedVersion",
      "serviceDetail.checks.detail.latestVersion",
      "serviceDetail.checks.detail.versionCommandPresent",
      "serviceDetail.checks.detail.latestVersionCommandPresent",
      "serviceDetail.checks.detail.buildServices",
      "serviceDetail.checks.details.open",
      "serviceDetail.checks.details.commits",
      "serviceDetail.checks.details.images",
      "serviceDetail.checks.details.localDigest",
      "serviceDetail.checks.details.remoteDigest",
      "serviceDetail.checks.details.warnings",
      "serviceDetail.checks.details.raw",
    ];

    for (const key of keys) {
      expect(en).toHaveProperty(key);
      expect(ru).toHaveProperty(key);
    }
  });
});

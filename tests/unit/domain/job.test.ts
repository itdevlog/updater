import { describe, expect, it } from "vitest";

import { isBuildFailedApply, isJobKind } from "@/lib/domain/job";

describe("isBuildFailedApply", () => {
  it("is true only for an apply job that failed at the build step", () => {
    expect(isBuildFailedApply("apply", "BUILD_FAILED")).toBe(true);
  });

  it("is false for other kinds and error codes", () => {
    expect(isBuildFailedApply("check", "BUILD_FAILED")).toBe(false);
    expect(isBuildFailedApply("apply", "COMPOSE_PULL_FAILED")).toBe(false);
    expect(isBuildFailedApply("apply", null)).toBe(false);
    expect(isBuildFailedApply("scan", null)).toBe(false);
  });
});

describe("isJobKind", () => {
  it("recognizes the supported job kinds", () => {
    expect(isJobKind("apply")).toBe(true);
    expect(isJobKind("check")).toBe(true);
    expect(isJobKind("nope")).toBe(false);
  });
});

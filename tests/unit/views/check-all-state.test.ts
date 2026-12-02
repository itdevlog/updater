import { describe, expect, it } from "vitest";
import { summarizeCheckAllResponse } from "@/lib/views/check-all-state";

describe("summarizeCheckAllResponse", () => {
  it("keeps per-server failures with names and codes", () => {
    const summary = summarizeCheckAllResponse({
      jobs: [
        { serverId: "a", serverName: "alpha", outcome: "created" },
        { serverId: "b", serverName: "beta", outcome: "skipped" },
        { serverId: "c", serverName: "gamma", outcome: "failed", code: "SSH_CONNECT_FAILED" },
      ],
    });

    expect(summary).toEqual({
      created: 1,
      skipped: 1,
      failed: 1,
      failedServers: [{ serverName: "gamma", code: "SSH_CONNECT_FAILED" }],
    });
  });

  it("falls back to aggregate counts and tolerates malformed results", () => {
    expect(
      summarizeCheckAllResponse({ created: 2, skipped: 1, failed: 3, jobs: "not-an-array" }),
    ).toEqual({
      created: 2,
      skipped: 1,
      failed: 3,
      failedServers: [],
    });
    expect(summarizeCheckAllResponse(null)).toEqual({
      created: 0,
      skipped: 0,
      failed: 0,
      failedServers: [],
    });
  });
});

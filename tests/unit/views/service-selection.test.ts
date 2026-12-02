import { describe, expect, it } from "vitest";
import {
  buildBulkApplyRequest,
  currentPageSelection,
  prepareBulkApply,
  selectServicesOnPage,
  selectionAfterContextChange,
  selectionContextKey,
  summarizeBulkOutcomes,
  toggleServiceSelection,
  type BulkPreviewPayload,
  type SelectableService,
} from "@/lib/views/service-selection";

const base = {
  serverId: "srv-1",
  identifier: "id",
  path: null,
  previousState: null,
  status: "unknown" as const,
  currentVersion: null,
  availableVersion: null,
  updateAvailable: false,
  lastCheckedAt: null,
  lastAppliedAt: null,
  lastError: null,
  createdAt: 1,
  updatedAt: 1,
};

function service(
  id: string,
  type: SelectableService["type"],
  state: SelectableService["state"],
): SelectableService {
  return { ...base, id, name: `name-${id}`, type, state };
}

function preview(hash = "a".repeat(64)): BulkPreviewPayload {
  return {
    preview: [],
    commandPlanHash: hash,
    serviceUpdatedAt: 100,
    warnings: [],
  };
}

describe("service selection", () => {
  it("toggles a row and refuses a 101st id", () => {
    expect(toggleServiceSelection([], "a")).toEqual({ ids: ["a"], blockedByLimit: false });
    expect(toggleServiceSelection(["a"], "a")).toEqual({ ids: [], blockedByLimit: false });

    const full = Array.from({ length: 100 }, (_, index) => `id-${index}`);
    expect(toggleServiceSelection(full, "extra")).toEqual({
      ids: full,
      blockedByLimit: true,
    });
  });

  it("selects the current page only, preserves other selections and reports truncation", () => {
    expect(selectServicesOnPage(["x"], ["a", "b"], 100)).toEqual({
      ids: ["x", "a", "b"],
      blockedByLimit: false,
    });

    const page = Array.from({ length: 60 }, (_, index) => `page-${index}`);
    const existing = Array.from({ length: 60 }, (_, index) => `existing-${index}`);
    const result = selectServicesOnPage(existing, page, 100);
    expect(result.blockedByLimit).toBe(true);
    expect(result.ids).toHaveLength(100);
    expect(result.ids.slice(0, 60)).toEqual(existing);
  });
});

describe("selection context", () => {
  const base = { page: 1, state: "all", type: "all", sort: "name", order: "asc" } as const;

  it("clears selection whenever the page, filter or sort changes", () => {
    const key = selectionContextKey(base);
    expect(selectionAfterContextChange(key, base, ["a"])).toEqual(["a"]);
    expect(selectionAfterContextChange(key, { ...base, page: 2 }, ["a"])).toEqual([]);
    expect(selectionAfterContextChange(key, { ...base, state: "enabled" }, ["a"])).toEqual([]);
    expect(selectionAfterContextChange(key, { ...base, sort: "status" }, ["a"])).toEqual([]);
  });

  it("submits only selected rows that are on the current page", () => {
    expect(currentPageSelection(["a", "off-page"], ["a", "b"])).toEqual(["a"]);
    expect(currentPageSelection([], ["a"])).toEqual([]);
  });
});

describe("prepareBulkApply", () => {
  it("fetches previews only for enabled non-container services and keeps all ids", async () => {
    const rows = [
      service("git", "git", "enabled"),
      service("container", "container", "enabled"),
      service("missing", "git", "missing"),
      service("disabled", "git", "disabled"),
    ];
    const loaded: string[] = [];
    const prepared = await prepareBulkApply(
      rows,
      "srv-name",
      async () => null,
      async (id) => {
        loaded.push(id);
        return preview();
      },
    );

    expect(loaded).toEqual(["git"]);
    expect(prepared.items).toHaveLength(4);
    expect(prepared.items[0]).toMatchObject({ id: "git", eligible: true, serverName: "srv-name" });
    expect(prepared.items[1]).toMatchObject({
      id: "container",
      eligible: false,
      reasonKey: "serviceDetail.apply.reason.container",
    });
    expect(prepared.items[2]).toMatchObject({
      id: "missing",
      eligible: false,
      reasonKey: "serviceDetail.apply.reason.missing",
    });
    expect(prepared.items[3]).toMatchObject({
      id: "disabled",
      eligible: false,
      reasonKey: "serviceDetail.apply.reason.notEnabled",
    });

    expect(prepared.request).toEqual({
      action: "apply",
      ids: ["git", "container", "missing", "disabled"],
      confirmations: [{ id: "git", serviceUpdatedAt: 100, commandPlanHash: "a".repeat(64) }],
    });
  });

  it("keeps a failed preview in the dialog as ineligible instead of fabricating a hash", async () => {
    const prepared = await prepareBulkApply(
      [service("git", "git", "enabled")],
      "srv-name",
      async () => ({
        lastSuccessfulCheckAt: 500,
        risks: [{ code: "noRollback", labelKey: "serviceDetail.apply.risk.noRollback" }],
        eligibility: { eligible: true, reasonKey: null },
      }),
      async () => null,
    );

    expect(prepared.items[0]).toMatchObject({
      eligible: false,
      reasonKey: "serviceDetail.apply.reason.previewFailed",
      lastSuccessfulCheckAt: 500,
      preview: null,
    });
    expect(prepared.request.confirmations).toEqual([]);
  });
});

describe("bulk apply request and outcome summary", () => {
  it("sends every selected id but only eligible confirmations", () => {
    const request = buildBulkApplyRequest([
      { id: "git", eligible: true, preview: preview("b".repeat(64)) },
      { id: "container", eligible: false, preview: null },
    ]);

    expect(request).toEqual({
      action: "apply",
      ids: ["git", "container"],
      confirmations: [{ id: "git", serviceUpdatedAt: 100, commandPlanHash: "b".repeat(64) }],
    });
  });

  it("preserves every per-item outcome and counts the whole requested selection", () => {
    const summary = summarizeBulkOutcomes(
      ["git", "container", "active", "failed"],
      {
        batchId: "batch-1",
        items: [
          { id: "git", outcome: "created", jobId: "job-1" },
          { id: "container", outcome: "unsupported", code: "APPLY_NOT_SUPPORTED" },
          { id: "active", outcome: "skipped", jobId: "job-active" },
          { id: "failed", outcome: "failed", code: "PREVIEW_STALE" },
        ],
      },
      {
        git: "repo",
        container: "web",
        active: "active",
        failed: "broken",
      },
    );

    expect(summary.totalMatches).toBe(true);
    expect(summary.requested).toBe(4);
    expect(summary.batchId).toBe("batch-1");
    expect(summary.createdCount).toBe(1);
    expect(summary.counts).toEqual({
      created: 1,
      skipped: 1,
      unsupported: 1,
      failed: 1,
    });
    expect(summary.items.map((item) => item.name)).toEqual(["repo", "web", "active", "broken"]);
  });

  it("reports a mismatch when the response omits a requested id", () => {
    const summary = summarizeBulkOutcomes(
      ["a", "b"],
      { batchId: null, items: [{ id: "a", outcome: "failed", code: "NOT_FOUND" }] },
      { a: "a", b: "b" },
    );

    expect(summary.totalMatches).toBe(false);
    expect(summary.requested).toBe(2);
    expect(summary.items).toHaveLength(1);
  });
});

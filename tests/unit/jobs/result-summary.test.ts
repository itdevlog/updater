import { describe, expect, it } from "vitest";
import { JOB_ITEM_STATUSES, type JobResult } from "@/lib/domain/job";
import {
  batchResultsNeedAttention,
  jobCountKey,
  jobItemStatusKey,
  jobPhaseKey,
  jobResultNeedsAttention,
} from "@/lib/jobs/result-summary";
import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

function result(overrides: Partial<JobResult> = {}): JobResult {
  return {
    phase: "mutate",
    remoteChange: "confirmed",
    counts: { succeeded: 1 },
    ...overrides,
  };
}

describe("job result attention", () => {
  it("flags a partial item even when the overall job succeeded", () => {
    expect(
      jobResultNeedsAttention(
        result({
          items: [
            { serviceId: "ok-service", status: "ok" },
            { serviceId: "failed-service", status: "failed", errorCode: "BUILD_FAILED" },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("does not flag an ordinary successful result", () => {
    expect(
      jobResultNeedsAttention(
        result({
          items: [
            { serviceId: "clean-service", status: "ok" },
            { serviceId: "behind-service", status: "update_available" },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("flags warnings, failed counts and failed rechecks", () => {
    expect(jobResultNeedsAttention(result({ warnings: ["partial discovery"] }))).toBe(true);
    expect(jobResultNeedsAttention(result({ counts: { succeeded: 0, failed: 1 } }))).toBe(true);
    expect(jobResultNeedsAttention(result({ recheck: { performed: true, ok: false } }))).toBe(true);
  });

  it("uses every result in the batch, not only the current page", () => {
    const clean = result({ items: [{ serviceId: "clean", status: "ok" }] });
    const partial = result({
      items: [{ serviceId: "partial", status: "error", errorCode: "COMMAND_FAILED" }],
    });

    expect(batchResultsNeedAttention([clean])).toBe(false);
    expect(batchResultsNeedAttention([clean, null, partial])).toBe(true);
  });

  it("maps internal status, phase and count keys to translation keys", () => {
    expect(jobItemStatusKey("update_available")).toBe("jobs.itemStatus.update_available");
    expect(jobItemStatusKey("unexpected")).toBe("unexpected");
    expect(jobPhaseKey("preflight")).toBe("jobs.result.phase.preflight");
    expect(jobPhaseKey("unexpected")).toBe("unexpected");
    expect(jobCountKey("succeeded")).toBe("jobs.result.count.succeeded");
    expect(jobCountKey("total")).toBe("jobs.result.count.total");
    expect(jobCountKey("ok")).toBe("jobs.result.count.ok");
    expect(jobCountKey("update_available")).toBe("jobs.result.count.update_available");
    expect(jobCountKey("unknown")).toBe("jobs.result.count.unknown");
    expect(jobCountKey("unexpected")).toBe("unexpected");
  });

  it("provides RU/EN translations for every internal item status, phase and count", () => {
    const keys = [
      ...JOB_ITEM_STATUSES.map((status) => jobItemStatusKey(status)),
      ...["preflight", "mutate", "postcheck"].map((phase) => jobPhaseKey(phase)),
      ...[
        "succeeded",
        "failed",
        "skipped",
        "error",
        "total",
        "ok",
        "update_available",
        "unknown",
      ].map((count) => jobCountKey(count)),
    ];

    for (const key of keys) {
      expect(en).toHaveProperty(key);
      expect(ru).toHaveProperty(key);
    }
  });
});

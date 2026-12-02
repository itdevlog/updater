import { describe, expect, it } from "vitest";
import {
  MAX_RENDERED_LOG_ENTRIES,
  describeInitialLogWindow,
  shouldAutoScrollToTail,
} from "@/lib/jobs/log-view";

describe("job log window decisions", () => {
  it("opens a finished large log at the tail and reports earlier rows", () => {
    const window = describeInitialLogWindow({
      status: "succeeded",
      entryCount: MAX_RENDERED_LOG_ENTRIES,
      hasEarlierFromQuery: true,
      logBytes: 1_000_000,
    });

    expect(window.hasEarlier).toBe(true);
    expect(window.bounded).toBe(false);
    expect(window.scrollToTail).toBe(true);
    expect(shouldAutoScrollToTail(true, window.entryCount)).toBe(true);
  });

  it("does not claim earlier rows when the query found none", () => {
    const window = describeInitialLogWindow({
      status: "failed",
      entryCount: 20,
      hasEarlierFromQuery: false,
      logBytes: 400,
    });

    expect(window.hasEarlier).toBe(false);
    expect(window.scrollToTail).toBe(true);
  });

  it("reports bounded initial rendering only when the entry count exceeds the limit", () => {
    const window = describeInitialLogWindow({
      status: "succeeded",
      entryCount: MAX_RENDERED_LOG_ENTRIES + 1,
      hasEarlierFromQuery: true,
      logBytes: 2_000_000,
    });

    expect(window.bounded).toBe(true);
  });

  it("distinguishes expired logs from a job that simply has no output", () => {
    expect(
      describeInitialLogWindow({
        status: "succeeded",
        entryCount: 0,
        hasEarlierFromQuery: false,
        logBytes: 100,
      }).logsExpired,
    ).toBe(true);

    expect(
      describeInitialLogWindow({
        status: "succeeded",
        entryCount: 0,
        hasEarlierFromQuery: false,
        logBytes: 0,
      }).logsExpired,
    ).toBe(false);
  });

  it("keeps tail-following paused after the user scrolls up", () => {
    expect(shouldAutoScrollToTail(false, 500)).toBe(false);
    expect(shouldAutoScrollToTail(true, 500)).toBe(true);
    expect(shouldAutoScrollToTail(true, 0)).toBe(false);
  });
});

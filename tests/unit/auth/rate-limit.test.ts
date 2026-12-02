import { describe, expect, it } from "vitest";
import { LoginRateLimiter, MUTATION_RATE_LIMIT, MutationRateLimiter } from "@/lib/auth/rate-limit";

const WINDOW_MS = 15 * 60_000;

describe("LoginRateLimiter", () => {
  it("blocks after five failures and resets on success", () => {
    const now = 1_000;
    const limiter = new LoginRateLimiter(5, WINDOW_MS, () => now);

    for (let i = 0; i < 5; i++) {
      limiter.recordFailure("1.2.3.4");
    }
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);
    expect(limiter.isBlocked("5.6.7.8")).toBe(false);

    limiter.reset("1.2.3.4");
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);

    for (let i = 0; i < 4; i++) {
      limiter.recordFailure("1.2.3.4");
    }
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);
    limiter.recordFailure("1.2.3.4");
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);
  });

  it("expires buckets after the window", () => {
    let now = 1_000;
    const limiter = new LoginRateLimiter(5, WINDOW_MS, () => now);

    for (let i = 0; i < 5; i++) {
      limiter.recordFailure("1.2.3.4");
    }
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);

    now += WINDOW_MS;
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);

    // A new failure after expiry starts a fresh window rather than reviving count 5.
    limiter.recordFailure("1.2.3.4");
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);
    for (let i = 0; i < 4; i++) {
      limiter.recordFailure("1.2.3.4");
    }
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);
  });

  it("removes expired buckets during cleanup", () => {
    let now = 1_000;
    const limiter = new LoginRateLimiter(5, WINDOW_MS, () => now);

    limiter.recordFailure("a");
    limiter.recordFailure("b");
    expect(limiter.size).toBe(2);

    now += WINDOW_MS;
    expect(limiter.isBlocked("a")).toBe(false);
    expect(limiter.size).toBe(0);
  });

  it("caps the number of buckets by evicting the oldest entries", () => {
    const limiter = new LoginRateLimiter(5, WINDOW_MS, () => 1_000, 3);

    limiter.recordFailure("a");
    limiter.recordFailure("b");
    limiter.recordFailure("c");
    limiter.recordFailure("d");

    expect(limiter.size).toBe(3);
    expect(limiter.isBlocked("a")).toBe(false);
    expect(limiter.isBlocked("b")).toBe(false);
    expect(limiter.isBlocked("c")).toBe(false);
    expect(limiter.isBlocked("d")).toBe(false);

    for (let i = 0; i < 5; i++) {
      limiter.recordFailure("d");
    }
    expect(limiter.isBlocked("d")).toBe(true);
    expect(limiter.size).toBe(3);
  });
});

describe("MutationRateLimiter", () => {
  it("allows 20 mutations per minute and blocks the next one", () => {
    let now = 10_000;
    const limiter = new MutationRateLimiter(() => now);

    for (let i = 0; i < 20; i++) {
      expect(limiter.consume("admin:1.2.3.4")).toBe(true);
    }
    expect(limiter.isBlocked("admin:1.2.3.4")).toBe(true);
    expect(limiter.consume("admin:1.2.3.4")).toBe(false);

    now += MUTATION_RATE_LIMIT.windowMs;
    expect(limiter.consume("admin:1.2.3.4")).toBe(true);
  });

  it("uses a 20 request per minute budget", () => {
    expect(MUTATION_RATE_LIMIT.limit).toBe(20);
    expect(MUTATION_RATE_LIMIT.windowMs).toBe(60_000);
  });
});

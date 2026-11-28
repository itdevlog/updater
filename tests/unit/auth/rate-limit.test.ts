import { describe, expect, it } from "vitest";

import { LoginRateLimiter } from "@/lib/auth/rate-limit";

const WINDOW_MS = 15 * 60_000;

function setup(limit = 5) {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter(limit, WINDOW_MS, () => now);

  return {
    limiter,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("LoginRateLimiter", () => {
  it("blocks after five failures within the window", () => {
    const { limiter } = setup();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      limiter.recordFailure("1.2.3.4");
    }
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);

    limiter.recordFailure("1.2.3.4");
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);
  });

  it("tracks each address independently", () => {
    const { limiter } = setup();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      limiter.recordFailure("1.2.3.4");
    }

    expect(limiter.isBlocked("1.2.3.4")).toBe(true);
    expect(limiter.isBlocked("5.6.7.8")).toBe(false);
  });

  it("unblocks once the window has elapsed", () => {
    const { limiter, advance } = setup();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      limiter.recordFailure("1.2.3.4");
    }
    advance(WINDOW_MS);

    expect(limiter.isBlocked("1.2.3.4")).toBe(false);
  });

  it("starts counting a fresh window after expiry", () => {
    const { limiter, advance } = setup();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      limiter.recordFailure("1.2.3.4");
    }
    advance(WINDOW_MS - 1);
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);

    advance(1);
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);

    limiter.recordFailure("1.2.3.4");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      limiter.recordFailure("1.2.3.4");
    }
    expect(limiter.isBlocked("1.2.3.4")).toBe(false);

    limiter.recordFailure("1.2.3.4");
    expect(limiter.isBlocked("1.2.3.4")).toBe(true);
  });

  it("clears a single address with reset", () => {
    const { limiter } = setup();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      limiter.recordFailure("1.2.3.4");
    }
    limiter.reset("1.2.3.4");

    expect(limiter.isBlocked("1.2.3.4")).toBe(false);
  });

  it("defaults to five failures per fifteen minutes", () => {
    const limiter = new LoginRateLimiter();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      limiter.recordFailure("10.0.0.1");
    }

    expect(limiter.isBlocked("10.0.0.1")).toBe(true);
  });
});

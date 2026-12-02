export const LOGIN_RATE_LIMIT = {
  limit: 5,
  windowMs: 15 * 60_000,
} as const;

export const MUTATION_RATE_LIMIT = {
  limit: 20,
  windowMs: 60_000,
} as const;

/** Host-key probes have their own budget, separate from mutations. */
export const PROBE_RATE_LIMIT = {
  limit: 20,
  windowMs: 60_000,
} as const;

/** Bulk check/apply has its own bucket, separate from single mutations. */
export const BULK_RATE_LIMIT = {
  limit: 20,
  windowMs: 60_000,
} as const;

/** Check-all has its own bucket, separate from single mutations and bulk. */
export const CHECK_ALL_RATE_LIMIT = {
  limit: 20,
  windowMs: 60_000,
} as const;

export const MAX_RATE_LIMIT_BUCKETS = 10_000;

export interface BucketedRateLimiter {
  isBlocked(key: string): boolean;
  recordFailure(key: string): void;
  reset(key: string): void;
  consume(key: string): boolean;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window in-memory limiter. Expired buckets are pruned on every access
 * and the map has a hard upper bound, so spoofed identifiers cannot grow
 * memory without limit.
 */
export class LoginRateLimiter implements BucketedRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly limit: number = LOGIN_RATE_LIMIT.limit,
    private readonly windowMs: number = LOGIN_RATE_LIMIT.windowMs,
    private readonly now: () => number = () => Date.now(),
    private readonly maxBuckets: number = MAX_RATE_LIMIT_BUCKETS,
  ) {
    if (limit < 1 || windowMs < 1 || maxBuckets < 1) {
      throw new Error("Rate limiter limits must be positive");
    }
  }

  get size(): number {
    this.pruneExpired();
    return this.buckets.size;
  }

  isBlocked(key: string): boolean {
    this.pruneExpired();
    const bucket = this.buckets.get(key);
    return bucket !== undefined && bucket.count >= this.limit;
  }

  recordFailure(key: string): void {
    const now = this.now();
    this.pruneExpired(now);

    const existing = this.buckets.get(key);
    if (existing !== undefined && existing.resetAt > now) {
      existing.count += 1;
      return;
    }

    if (existing !== undefined) {
      this.buckets.delete(key);
    }
    this.makeRoom();
    this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** Consumes one slot, or reports false without consuming when blocked. */
  consume(key: string): boolean {
    if (this.isBlocked(key)) {
      return false;
    }
    this.recordFailure(key);
    return true;
  }

  private pruneExpired(now = this.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }

  private makeRoom(): void {
    while (this.buckets.size >= this.maxBuckets) {
      const oldest = this.buckets.keys().next();
      if (oldest.done === true) {
        return;
      }
      this.buckets.delete(oldest.value);
    }
  }
}

/** Twenty mutating requests per minute, keyed by administrator/IP. */
export class MutationRateLimiter extends LoginRateLimiter {
  constructor(now: () => number = () => Date.now()) {
    super(MUTATION_RATE_LIMIT.limit, MUTATION_RATE_LIMIT.windowMs, now);
  }
}

/** Twenty host-key probes per minute per client IP. */
export class ProbeRateLimiter extends LoginRateLimiter {
  constructor(now: () => number = () => Date.now()) {
    super(PROBE_RATE_LIMIT.limit, PROBE_RATE_LIMIT.windowMs, now);
  }
}

/** Twenty bulk requests per minute per client IP, separate from mutations. */
export class BulkRateLimiter extends LoginRateLimiter {
  constructor(now: () => number = () => Date.now()) {
    super(BULK_RATE_LIMIT.limit, BULK_RATE_LIMIT.windowMs, now);
  }
}

/** Twenty check-all requests per minute per client IP. */
export class CheckAllRateLimiter extends LoginRateLimiter {
  constructor(now: () => number = () => Date.now()) {
    super(CHECK_ALL_RATE_LIMIT.limit, CHECK_ALL_RATE_LIMIT.windowMs, now);
  }
}

/** One process-wide login limiter, shared by every login request. */
export const loginRateLimiter = new LoginRateLimiter();

/** Shared budget for later probe/check-all/bulk mutation routes. */
export const mutationRateLimiter = new MutationRateLimiter();

/** Dedicated process-wide probe limiter, never shared with mutations. */
export const probeRateLimiter = new ProbeRateLimiter();

/** Dedicated process-wide bulk limiter, never shared with single mutations. */
export const bulkRateLimiter = new BulkRateLimiter();

/** Dedicated process-wide check-all limiter, never shared with mutations or bulk. */
export const checkAllRateLimiter = new CheckAllRateLimiter();

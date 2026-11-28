interface FailureRecord {
  count: number;
  windowStart: number;
}

export const LOGIN_RATE_LIMIT = 5;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60_000;

/**
 * In-memory fixed-window rate limiter for failed login attempts.
 *
 * The clock is injectable so tests can advance time without sleeping.
 */
export class LoginRateLimiter {
  private readonly attempts = new Map<string, FailureRecord>();

  constructor(
    private readonly limit: number = LOGIN_RATE_LIMIT,
    private readonly windowMs: number = LOGIN_RATE_LIMIT_WINDOW_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  isBlocked(ip: string): boolean {
    const record = this.attempts.get(ip);
    if (record === undefined) {
      return false;
    }

    if (this.isExpired(record)) {
      this.attempts.delete(ip);
      return false;
    }

    return record.count >= this.limit;
  }

  recordFailure(ip: string): void {
    const timestamp = this.now();
    const record = this.attempts.get(ip);

    if (record === undefined || this.isExpired(record, timestamp)) {
      this.attempts.set(ip, { count: 1, windowStart: timestamp });
      return;
    }

    record.count += 1;
  }

  reset(ip: string): void {
    this.attempts.delete(ip);
  }

  private isExpired(record: FailureRecord, timestamp: number = this.now()): boolean {
    return timestamp - record.windowStart >= this.windowMs;
  }
}

/** Process-wide limiter used by the login route. */
export const loginRateLimiter = new LoginRateLimiter();

export interface ScanGateOptions {
  cooldownMs?: number;
  now?: () => number;
}

export const SCAN_COOLDOWN_MS = 3_000;

/**
 * Process-wide single-flight gate for network scans. It rejects a second scan
 * while one is running and keeps a short cooldown after every attempt so a
 * client cannot hammer the LAN immediately after completion.
 */
export class ScanGate {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private running = false;
  private lastFinishedAt: number | null = null;

  constructor(options: ScanGateOptions = {}) {
    this.cooldownMs = options.cooldownMs ?? SCAN_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  get active(): boolean {
    return this.running;
  }

  tryStart(): boolean {
    if (this.running) {
      return false;
    }

    const now = this.now();
    if (this.lastFinishedAt !== null && now - this.lastFinishedAt < this.cooldownMs) {
      return false;
    }

    this.running = true;

    return true;
  }

  finish(): void {
    this.running = false;
    this.lastFinishedAt = this.now();
  }

  reset(): void {
    this.running = false;
    this.lastFinishedAt = null;
  }
}

export const scanGate = new ScanGate();

export function resetScanGateForTests(): void {
  scanGate.reset();
}

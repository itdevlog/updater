import { isTerminalJobStatus } from "@/lib/domain/job";

export const MAX_RENDERED_LOG_ENTRIES = 500;

export interface InitialLogWindowInput {
  status: string;
  entryCount: number;
  /** True when the page query found stored rows before the initial tail. */
  hasEarlierFromQuery: boolean;
  logBytes: number;
  maxRendered?: number;
}

export interface InitialLogWindow {
  entryCount: number;
  hasEarlier: boolean;
  bounded: boolean;
  scrollToTail: boolean;
  logsExpired: boolean;
}

/**
 * Initial log rendering is based on the real stored window, not a guessed line
 * count. A finished job still opens at the newest rows and reports earlier rows
 * only when the page query actually found them.
 */
export function describeInitialLogWindow(input: InitialLogWindowInput): InitialLogWindow {
  const maxRendered = input.maxRendered ?? MAX_RENDERED_LOG_ENTRIES;
  const terminal = isTerminalJobStatus(input.status);

  return {
    entryCount: input.entryCount,
    hasEarlier: input.hasEarlierFromQuery,
    bounded: input.entryCount > maxRendered,
    scrollToTail: input.entryCount > 0,
    logsExpired: terminal && input.entryCount === 0 && input.logBytes > 0,
  };
}

/** Tail following stops only when the user scrolls up, regardless of job state. */
export function shouldAutoScrollToTail(stick: boolean, entryCount: number): boolean {
  return stick && entryCount > 0;
}

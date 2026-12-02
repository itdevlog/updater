import net from "node:net";
import { parseIpv4Cidr } from "@/lib/domain/settings";
import { UpdaterError } from "@/lib/errors";

export interface ScanTarget {
  cidr: string;
  port: number;
}

export interface ScanOptions {
  concurrency?: number;
  connectTimeoutMs?: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface ScanResult {
  hosts: string[];
  scanned: number;
  durationMs: number;
}

const DEFAULT_CONCURRENCY = 32;
const DEFAULT_CONNECT_TIMEOUT_MS = 600;
const DEFAULT_TOTAL_TIMEOUT_MS = 30_000;

type CancelReason = "timeout" | "abort";

/**
 * Enumerates the scannable IPv4 hosts in a /24-/32 network. Network and
 * broadcast addresses are excluded for /24-/30; /31 and /32 include every
 * address as required by their point-to-point semantics.
 */
export function enumerateHosts(cidr: string): string[] {
  const parsed = parseIpv4Cidr(cidr);

  if (parsed === null) {
    throw new UpdaterError("VALIDATION_ERROR", "Invalid IPv4 CIDR");
  }

  const size = 2 ** (32 - parsed.prefix);
  let first = parsed.network;
  let last = parsed.network + size - 1;

  if (parsed.prefix <= 30) {
    first += 1;
    last -= 1;
  }

  const hosts: string[] = [];
  for (let address = first; address <= last; address += 1) {
    hosts.push(formatAddress(address));
  }

  return hosts;
}

/**
 * TCP-only host discovery. It never performs an SSH handshake, sends
 * credentials, reads a banner or persists anything. A successful connect means
 * only that the configured port accepted a TCP connection.
 */
export async function scanNetwork(
  target: ScanTarget,
  options: ScanOptions = {},
): Promise<ScanResult> {
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65_535) {
    throw new UpdaterError("VALIDATION_ERROR", "Port must be an integer between 1 and 65535");
  }

  const hosts = enumerateHosts(target.cidr);
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;

  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new UpdaterError("VALIDATION_ERROR", "Concurrency must be a positive integer");
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  let cancelReason: CancelReason | null = null;
  let outerSignal: AbortSignal | undefined;

  const cancel = (reason: CancelReason) => {
    if (cancelReason === null) {
      cancelReason = reason;
    }
    controller.abort();
  };
  const onOuterAbort = () => cancel("abort");

  if (options.signal !== undefined) {
    outerSignal = options.signal;
    if (outerSignal.aborted) {
      cancel("abort");
    } else {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  const totalTimer = setTimeout(() => cancel("timeout"), totalTimeoutMs);

  try {
    if (cancelReason !== null) {
      throw cancelError(cancelReason);
    }

    const found = new Set<string>();
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
      for (;;) {
        if (cancelReason !== null) {
          throw cancelError(cancelReason);
        }

        const index = nextIndex;
        nextIndex += 1;

        if (index >= hosts.length) {
          return;
        }

        const host = hosts[index];
        const connected = await connectTcp(host, target.port, connectTimeoutMs, controller.signal);

        if (cancelReason !== null) {
          throw cancelError(cancelReason);
        }
        if (connected) {
          found.add(host);
        }
      }
    };

    const workerCount = Math.min(concurrency, hosts.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (cancelReason !== null) {
      throw cancelError(cancelReason);
    }

    return {
      hosts: [...found].sort(compareAddresses),
      scanned: hosts.length,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(totalTimer);
    if (outerSignal !== undefined) {
      outerSignal.removeEventListener("abort", onOuterAbort);
    }
    if (!controller.signal.aborted) {
      controller.abort();
    }
  }
}

function connectTcp(
  host: string,
  port: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);

      return;
    }

    const socket = new net.Socket();
    let settled = false;

    const finish = (connected: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      socket.removeAllListeners();
      socket.destroy();
      resolve(connected);
    };
    const onAbort = () => finish(false);

    const timer = setTimeout(() => finish(false), timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));

    try {
      socket.connect({ host, port });
    } catch {
      finish(false);
    }
  });
}

function cancelError(reason: CancelReason): UpdaterError {
  return new UpdaterError(
    "COMMAND_TIMEOUT",
    reason === "abort" ? "Network scan was cancelled" : "Network scan timed out",
  );
}

function formatAddress(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");
}

function compareAddresses(left: string, right: string): number {
  return addressNumber(left) - addressNumber(right);
}

function addressNumber(value: string): number {
  return value.split(".").reduce((current, octet) => current * 256 + Number(octet), 0);
}

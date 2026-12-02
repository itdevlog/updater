import { z } from "zod";

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export interface ScanNetwork {
  cidr: string;
  port: number;
}

export interface ParsedIpv4Cidr {
  network: number;
  prefix: number;
  cidr: string;
}

const IPV4_CIDR_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

export function formatIpv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join(".");
}

/**
 * Parses an IPv4 CIDR limited to the scan range /24-/32 and returns its
 * canonical network address. IPv6, public ranges and hostnames are handled by
 * the caller; this helper only performs strict syntax and prefix validation.
 */
export function parseIpv4Cidr(value: string): ParsedIpv4Cidr | null {
  const match = IPV4_CIDR_PATTERN.exec(value.trim());

  if (match === null) {
    return null;
  }

  const octets = [match[1], match[2], match[3], match[4]].map((octet) => Number(octet));
  const prefix = Number(match[5]);

  if (prefix < 24 || prefix > 32) {
    return null;
  }
  if (octets.some((octet) => octet < 0 || octet > 255)) {
    return null;
  }

  const address = octets.reduce((current, octet) => current * 256 + octet, 0);
  const mask = prefix === 32 ? 0xffff_ffff : (0xffff_ffff << (32 - prefix)) >>> 0;
  const network = (address & mask) >>> 0;

  return {
    network,
    prefix,
    cidr: `${formatIpv4(network)}/${prefix}`,
  };
}

export function isAllowedScanIpv4(value: number): boolean {
  const first = (value >>> 24) & 255;
  const second = (value >>> 16) & 255;

  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first === 127 ||
    (first === 169 && second === 254)
  );
}

/**
 * Canonicalizes a scan target and rejects anything outside the explicitly
 * supported private, loopback and link-local IPv4 ranges.
 */
export function normalizeScanNetwork(input: { cidr: string; port: number }): ScanNetwork | null {
  const parsed = parseIpv4Cidr(input.cidr);

  if (parsed === null || !isAllowedScanIpv4(parsed.network)) {
    return null;
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) {
    return null;
  }

  return { cidr: parsed.cidr, port: input.port };
}

export const scanNetworkSchema = z
  .object({
    cidr: z.string().trim().min(1),
    port: z.number().int().min(1).max(65_535),
  })
  .strict()
  .transform((value, ctx) => {
    const normalized = normalizeScanNetwork(value);

    if (normalized === null) {
      ctx.addIssue({
        code: "custom",
        message: "must be an allowed private IPv4 CIDR (/24-/32) with a valid port",
      });

      return z.NEVER;
    }

    return normalized;
  });

export const scanNetworksSchema = z
  .array(scanNetworkSchema)
  .max(8)
  .superRefine((networks, ctx) => {
    const seen = new Set<string>();

    networks.forEach((network, index) => {
      const key = `${network.cidr}:${network.port}`;

      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: "scan networks must be unique by cidr and port",
          path: [index],
        });
      }
      seen.add(key);
    });
  });

export const settingsSchema = z.object({
  checkIntervalHours: z.number().int().positive(),
  globalConcurrency: z.number().int().positive(),
  scanRoots: z.array(z.string().min(1)),
  scanMaxDepth: z.number().int().positive(),
  jobLogRetentionDays: z.number().int().positive(),
  jobRetentionDays: z.number().int().positive(),
  checkRetentionDays: z.number().int().positive(),
  logMaxBytes: z.number().int().positive(),
  locale: z.enum(["ru", "en"]),
  timezone: z.string().min(1).refine(isValidTimezone, "must be a valid IANA timezone"),
  scanNetworks: scanNetworksSchema,
});

export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  checkIntervalHours: 6,
  globalConcurrency: 3,
  scanRoots: ["/opt", "/srv", "/home"],
  scanMaxDepth: 4,
  jobLogRetentionDays: 30,
  jobRetentionDays: 90,
  checkRetentionDays: 90,
  logMaxBytes: 10485760,
  locale: "ru",
  timezone: "UTC",
  scanNetworks: [],
};

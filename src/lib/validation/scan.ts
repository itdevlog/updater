import { z } from "zod";
import { normalizeScanNetwork } from "@/lib/domain/settings";

/**
 * API body for a network scan. Normalization and private-range enforcement use
 * the same domain helper as settings, so only canonical configured pairs can
 * reach the scan engine.
 */
export const networkScanBodySchema = z
  .object({
    cidr: z.string().trim().min(1),
    port: z.coerce.number().int().min(1).max(65_535),
  })
  .strict()
  .transform((value, ctx) => {
    const normalized = normalizeScanNetwork(value);

    if (normalized === null) {
      ctx.addIssue({
        code: "custom",
        message: "must be a configured private IPv4 CIDR (/24-/32) and port",
      });

      return z.NEVER;
    }

    return normalized;
  });

import { z } from "zod";
import { scanNetworksSchema, isValidTimezone, type ScanNetwork } from "@/lib/domain/settings";

const positiveInteger = z.coerce.number().int().positive();

const scanRootSchema = z.string().trim().min(1);
const scanRootsSchema = z.union([
  z.array(scanRootSchema).min(1),
  z
    .string()
    .transform((value) =>
      value
        .split(/[\n,]/)
        .map((root) => root.trim())
        .filter((root) => root.length > 0),
    )
    .refine((roots) => roots.length > 0, "at least one scan root is required"),
]);

function scanNetworksFromText(value: string, ctx: z.RefinementCtx): ScanNetwork[] | typeof z.NEVER {
  const entries: Array<{ cidr: string; port: number }> = [];

  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      continue;
    }

    const parts = trimmed.split(/\s+/);

    if (parts.length > 2) {
      ctx.addIssue({
        code: "custom",
        message: "each line must contain a CIDR and an optional port",
      });

      return z.NEVER;
    }

    const portText = parts[1];
    if (portText !== undefined && !/^\d+$/.test(portText)) {
      ctx.addIssue({ code: "custom", message: "port must be a number" });

      return z.NEVER;
    }

    entries.push({
      cidr: parts[0],
      port: portText === undefined ? 22 : Number(portText),
    });
  }

  const parsed = scanNetworksSchema.safeParse(entries);

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({
        code: "custom",
        message: issue.message,
        path: issue.path,
      });
    }

    return z.NEVER;
  }

  return parsed.data;
}

/**
 * The settings form accepts scan networks either as the canonical JSON array
 * or as one `CIDR [PORT]` line per textarea row. Validation and normalization
 * are delegated to the same domain schema used for stored settings.
 */
export const scanNetworksInputSchema = z.union([
  scanNetworksSchema,
  z.string().transform((value, ctx) => scanNetworksFromText(value, ctx)),
]);

/**
 * Form-facing validation over exactly the existing settings domain. Numeric
 * HTML form values are coerced, scan roots accept either an array or the
 * textarea's newline/comma-separated text, and unknown fields are rejected.
 */
export const settingsFormSchema = z
  .object({
    checkIntervalHours: positiveInteger,
    globalConcurrency: positiveInteger,
    scanRoots: scanRootsSchema,
    scanMaxDepth: positiveInteger,
    jobLogRetentionDays: positiveInteger,
    jobRetentionDays: positiveInteger,
    checkRetentionDays: positiveInteger,
    logMaxBytes: positiveInteger,
    locale: z.enum(["ru", "en"]),
    timezone: z.string().trim().min(1).refine(isValidTimezone, "must be a valid IANA timezone"),
    scanNetworks: scanNetworksInputSchema,
  })
  .strict();

export const settingsPatchSchema = settingsFormSchema.partial().strict();

export type SettingsFormInput = z.infer<typeof settingsFormSchema>;
export type SettingsPatchInput = z.infer<typeof settingsPatchSchema>;

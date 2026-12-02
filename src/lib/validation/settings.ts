import { z } from "zod";
import { isValidTimezone } from "@/lib/domain/settings";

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
  })
  .strict();

export const settingsPatchSchema = settingsFormSchema.partial().strict();

export type SettingsFormInput = z.infer<typeof settingsFormSchema>;
export type SettingsPatchInput = z.infer<typeof settingsPatchSchema>;

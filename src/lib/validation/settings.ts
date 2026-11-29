import { z } from "zod";

import { settingsSchema } from "@/lib/domain/settings";

const MEGABYTE = 1024 * 1024;

function isAbsoluteScanRoot(value: string): boolean {
  return value.startsWith("/") && !value.includes("\0") && !value.split("/").includes("..");
}

const scanRootSchema = z
  .string()
  .trim()
  .min(1, "scanRoots entries must not be empty")
  .refine(isAbsoluteScanRoot, { message: "scanRoots entries must be absolute paths" });

/**
 * The settings accepted from the dashboard form. It tightens the shared
 * domain schema with the limits the UI exposes, so a malformed manual PATCH
 * cannot bypass the number inputs or store an unusable scan root.
 */
export const settingsFormSchema = settingsSchema.extend({
  checkIntervalHours: z.number().int().min(1).max(168),
  globalConcurrency: z.number().int().min(1).max(10),
  scanRoots: z.array(scanRootSchema).min(1),
  scanMaxDepth: z.number().int().min(1).max(8),
  jobLogRetentionDays: z.number().int().min(1).max(3_650),
  jobRetentionDays: z.number().int().min(1).max(3_650),
  checkRetentionDays: z.number().int().min(1).max(3_650),
  logMaxBytes: z
    .number()
    .int()
    .min(MEGABYTE)
    .max(100 * MEGABYTE),
});

export type SettingsFormValues = z.infer<typeof settingsFormSchema>;

/** A non-empty subset of settings; the API merges it over the stored values. */
export const settingsPatchSchema = settingsFormSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "At least one setting is required",
  });

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

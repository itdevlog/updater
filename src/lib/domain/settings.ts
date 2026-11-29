import { z } from "zod";

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const settingsSchema = z.object({
  checkIntervalHours: z.number().int().min(1),
  globalConcurrency: z.number().int().min(1),
  scanRoots: z.array(z.string().min(1)).min(1),
  scanMaxDepth: z.number().int().min(1),
  jobLogRetentionDays: z.number().int().min(1),
  jobRetentionDays: z.number().int().min(1),
  checkRetentionDays: z.number().int().min(1),
  logMaxBytes: z.number().int().min(1),
  locale: z.enum(["ru", "en"]),
  timezone: z
    .string()
    .min(1)
    .refine(isValidTimeZone, { message: "timezone must be a valid IANA timezone" }),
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
  logMaxBytes: 10 * 1024 * 1024,
  locale: "ru",
  timezone: "UTC",
};

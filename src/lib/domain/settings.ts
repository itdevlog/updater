import { z } from "zod";

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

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
};

import { z } from "zod";

const hashSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/, "must be a lowercase SHA-256 hex digest");

export const aptApplySchema = z
  .object({
    commandPlanHash: hashSchema,
  })
  .strict();

export type AptApplyInput = z.infer<typeof aptApplySchema>;

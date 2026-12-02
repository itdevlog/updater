import { z } from "zod";
import { JOB_KINDS, JOB_STATUSES } from "@/lib/domain/job";

const idSchema = z.string().trim().min(1).max(128);
const pageSchema = z.coerce.number().int().min(1).default(1);
const pageSizeSchema = z.coerce
  .number()
  .int()
  .refine((value) => value === 50 || value === 100, "pageSize must be 50 or 100")
  .default(50);

export const jobIdSchema = z.object({
  id: idSchema,
});

export const jobListQuerySchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  kind: z.enum(JOB_KINDS).optional(),
  serverId: idSchema.optional(),
  batchId: idSchema.optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
});

export const serverCheckBodySchema = z
  .object({
    serviceId: idSchema.optional(),
  })
  .strict();

export type JobListQuery = z.infer<typeof jobListQuerySchema>;
export type ServerCheckBody = z.infer<typeof serverCheckBodySchema>;

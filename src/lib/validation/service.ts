import { z } from "zod";

const idSchema = z.string().trim().min(1).max(128);
const hashSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/, "must be a lowercase SHA-256 hex digest");

export { serviceConfigSchema } from "@/lib/domain/service-config";

export const BULK_MAX_IDS = 100;

/** States an administrator may choose from the UI. `missing` is discovery-only. */
export const SERVICE_USER_STATES = ["discovered", "enabled", "disabled", "ignored"] as const;
export type ServiceUserState = (typeof SERVICE_USER_STATES)[number];

const serviceNameSchema = z
  .string()
  .refine((value) => !/[\0\r\n\t]/.test(value), "must not contain control characters")
  .trim()
  .min(1)
  .max(100);

export const serviceIdSchema = z.object({
  id: idSchema,
});

export const unsavedServicePreviewSchema = z
  .object({
    serviceId: idSchema,
    config: z.record(z.string(), z.unknown()),
  })
  .strict();

export const serviceApplySchema = z
  .object({
    serviceUpdatedAt: z.number().int().nonnegative(),
    commandPlanHash: hashSchema,
  })
  .strict();

/**
 * Editable service fields. `config` is intentionally a generic object here:
 * the route validates it against the stored service type before persisting.
 */
export const servicePatchSchema = z
  .object({
    name: serviceNameSchema.optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((patch) => patch.name !== undefined || patch.config !== undefined, {
    message: "patch must contain at least one field",
  });

export const serviceStateSchema = z
  .object({
    state: z.enum(SERVICE_USER_STATES),
  })
  .strict();

const bulkConfirmationSchema = z
  .object({
    id: idSchema,
    serviceUpdatedAt: z.number().int().nonnegative(),
    commandPlanHash: hashSchema,
  })
  .strict();

/**
 * `ids` keeps request order and is capped at 100. Apply confirmations are
 * optional at the schema level so the route can still return a per-item
 * `failed` result for an item whose preview was omitted. When present, every
 * confirmation must refer to a requested id and ids must be unique.
 */
export const bulkServiceSchema = z
  .object({
    action: z.enum(["check", "apply"]),
    ids: z.array(idSchema).min(1).max(BULK_MAX_IDS),
    confirmations: z.array(bulkConfirmationSchema).max(BULK_MAX_IDS).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.ids).size !== value.ids.length) {
      ctx.addIssue({ code: "custom", message: "ids must be unique", path: ["ids"] });
    }

    const confirmations = value.confirmations ?? [];
    if (new Set(confirmations.map((item) => item.id)).size !== confirmations.length) {
      ctx.addIssue({
        code: "custom",
        message: "confirmation ids must be unique",
        path: ["confirmations"],
      });
    }

    const requested = new Set(value.ids);
    for (const confirmation of confirmations) {
      if (!requested.has(confirmation.id)) {
        ctx.addIssue({
          code: "custom",
          message: "confirmation id must be present in ids",
          path: ["confirmations"],
        });
      }
    }
  });

export type UnsavedServicePreviewInput = z.infer<typeof unsavedServicePreviewSchema>;
export type ServiceApplyInput = z.infer<typeof serviceApplySchema>;
export type ServicePatchInput = z.infer<typeof servicePatchSchema>;
export type ServiceStateInput = z.infer<typeof serviceStateSchema>;
export type BulkServiceInput = z.infer<typeof bulkServiceSchema>;
export type BulkConfirmation = z.infer<typeof bulkConfirmationSchema>;

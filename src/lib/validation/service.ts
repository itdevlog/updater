import { z } from "zod";

import {
  parseServiceConfig,
  serviceConfigSchema,
  type ServiceConfig,
} from "@/lib/domain/service-config";
import type { ServiceState } from "@/lib/domain/types";

/** States an administrator may assign through the UI/API. */
export const USER_SERVICE_STATES = ["enabled", "disabled", "ignored"] as const;

export type UserServiceState = (typeof USER_SERVICE_STATES)[number];

/** Maximum number of services in one bulk action. */
export const MAX_BULK_SERVICES = 100;

export const BULK_ACTIONS = ["check", "apply"] as const;

export type BulkAction = (typeof BULK_ACTIONS)[number];

export const serviceNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(100, "Name must be at most 100 characters");

/**
 * Body of `PATCH /api/services/:id`. `config` stays `unknown` because its
 * shape depends on the stored service type; the route validates it through
 * `serviceConfigSchema(type)` before writing.
 */
export const servicePatchSchema = z
  .object({
    name: serviceNameSchema.optional(),
    config: z.unknown().optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.config !== undefined, {
    message: "Provide name or config",
  });

export const serviceStateSchema = z
  .object({
    state: z.enum(USER_SERVICE_STATES),
  })
  .strict();

export const bulkActionSchema = z
  .object({
    action: z.enum(BULK_ACTIONS),
    ids: z
      .array(z.string().trim().min(1, "Service id must not be empty"))
      .min(1, "ids must contain at least one service id")
      .max(MAX_BULK_SERVICES, `A bulk action accepts at most ${MAX_BULK_SERVICES} service ids`),
  })
  .strict();

/** Narrows a persisted state to the states the state route accepts. */
export function isUserServiceState(value: string): value is UserServiceState {
  return (USER_SERVICE_STATES as readonly string[]).includes(value);
}

/** Re-exported so callers use the single shared config schema. */
export { parseServiceConfig, serviceConfigSchema };
export type { ServiceConfig, ServiceState };

import type { CommandPhase, CommandPlan } from "@/lib/domain/command-plan";
import { serviceConfigSchema, type ServiceConfig } from "@/lib/domain/service-config";
import { SERVICE_TYPES } from "@/lib/domain/types";
import type { ErrorCode } from "@/lib/errors";
import { UpdaterError } from "@/lib/errors";

export const JOB_KINDS = ["scan", "check", "apply", "apt_check", "apt_apply"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const ACTIVE_JOB_STATUSES = ["queued", "running"] as const;
export const TERMINAL_JOB_STATUSES = ["succeeded", "failed", "interrupted", "cancelled"] as const;
export type TerminalJobStatus = (typeof TERMINAL_JOB_STATUSES)[number];

export const JOB_CREATORS = ["user", "scheduler"] as const;
export type JobCreatedBy = (typeof JOB_CREATORS)[number];

export const JOB_STREAMS = ["stdout", "stderr", "system"] as const;
export type JobStream = (typeof JOB_STREAMS)[number];

export const REMOTE_CHANGES = ["none", "possible", "confirmed"] as const;
export type RemoteChange = (typeof REMOTE_CHANGES)[number];

/**
 * Payload for `apply`. `serviceUpdatedAt` and `configSnapshot` are the version
 * the administrator confirmed in the preview; the worker compares them again
 * before executing the immutable command plan.
 */
export interface ApplyJobPayload {
  kind: "apply";
  serviceUpdatedAt: number;
  configSnapshot: ServiceConfig;
  commandPlan: CommandPlan;
  commandPlanHash: string;
}

/** Payload for `apt_apply`; the plan is immutable once enqueued. */
export interface AptApplyJobPayload {
  kind: "apt_apply";
  commandPlan: CommandPlan;
  commandPlanHash: string;
}

export type JobPayload = ApplyJobPayload | AptApplyJobPayload;

/**
 * Enqueue-time payload. The job kind is already part of `CreateJobInput`, so
 * callers may omit the redundant `kind` discriminator; it is normalized into
 * the stored payload.
 */
export type ApplyJobPayloadInput = Omit<ApplyJobPayload, "kind"> & { kind?: "apply" };
export type AptApplyJobPayloadInput = Omit<AptApplyJobPayload, "kind"> & {
  kind?: "apt_apply";
};
export type JobPayloadInput = ApplyJobPayloadInput | AptApplyJobPayloadInput;

export interface CreateJobInput {
  kind: JobKind;
  serverId: string;
  serviceId?: string | null;
  batchId?: string | null;
  createdBy?: JobCreatedBy;
  payload?: JobPayloadInput;
}

export type JobItemStatus = "ok" | "update_available" | "unknown" | "error" | "skipped" | "failed";

export const JOB_ITEM_STATUSES: readonly JobItemStatus[] = [
  "ok",
  "update_available",
  "unknown",
  "error",
  "skipped",
  "failed",
];

export interface JobResultItem {
  serviceId: string;
  status: JobItemStatus;
  errorCode?: ErrorCode;
  errorMessage?: string;
  [key: string]: unknown;
}

export interface JobResultCounts {
  succeeded?: number;
  failed?: number;
  skipped?: number;
  [key: string]: number | undefined;
}

export interface JobRecheckResult {
  performed: boolean;
  ok?: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
  [key: string]: unknown;
}

/** Structured completion summary persisted in `jobs.result`. */
export interface JobResult {
  phase?: CommandPhase;
  remoteChange?: RemoteChange;
  counts?: JobResultCounts;
  items?: JobResultItem[];
  warnings?: string[];
  recheck?: JobRecheckResult;
  [key: string]: unknown;
}

const COMMAND_PHASES: readonly CommandPhase[] = ["preflight", "mutate", "postcheck"];

export function isJobKind(value: string): value is JobKind {
  return (JOB_KINDS as readonly string[]).includes(value);
}

function isPayloadJobKind(value: string): value is Extract<JobKind, "apply" | "apt_apply"> {
  return value === "apply" || value === "apt_apply";
}

export function isJobStatus(value: string): value is JobStatus {
  return (JOB_STATUSES as readonly string[]).includes(value);
}

export function isTerminalJobStatus(value: string): value is TerminalJobStatus {
  return (TERMINAL_JOB_STATUSES as readonly string[]).includes(value);
}

export function isJobStream(value: string): value is JobStream {
  return (JOB_STREAMS as readonly string[]).includes(value);
}

export function isJobCreator(value: string): value is JobCreatedBy {
  return (JOB_CREATORS as readonly string[]).includes(value);
}

export function isRemoteChange(value: string): value is RemoteChange {
  return (REMOTE_CHANGES as readonly string[]).includes(value);
}

/**
 * Validates an enqueue request completely before any database write. Apply
 * kinds must carry a matching, structurally valid payload.
 */
export function assertValidCreateJobInput(input: CreateJobInput): void {
  if (!isJobKind(input.kind)) {
    throw validationError(`Unknown job kind "${String(input.kind)}"`);
  }
  if (!isNonEmptyString(input.serverId)) {
    throw validationError("Job serverId must not be empty");
  }
  if (input.serviceId !== undefined && input.serviceId !== null) {
    if (!isNonEmptyString(input.serviceId)) {
      throw validationError("Job serviceId must not be empty");
    }
  }
  if (input.batchId !== undefined && input.batchId !== null) {
    if (!isNonEmptyString(input.batchId)) {
      throw validationError("Job batchId must not be empty");
    }
  }
  if (input.createdBy !== undefined && !isJobCreator(input.createdBy)) {
    throw validationError(`Unknown job creator "${String(input.createdBy)}"`);
  }

  if (input.kind === "apply" || input.kind === "apt_apply") {
    if (input.kind === "apply" && !isNonEmptyString(input.serviceId)) {
      throw validationError("Apply jobs require a serviceId");
    }
    if (input.payload === undefined) {
      throw validationError(`${input.kind} jobs require a payload`);
    }
    normalizeJobPayload(input.kind, input.payload);
    return;
  }

  if (input.payload !== undefined) {
    throw validationError(`${input.kind} jobs do not accept a payload`);
  }
}

export function serializeJobPayload(
  kind: JobKind,
  payload: JobPayloadInput | undefined,
): string | null {
  if (!isPayloadJobKind(kind)) {
    if (payload !== undefined) {
      throw validationError(`${kind} jobs cannot have a payload`);
    }
    return null;
  }
  if (payload === undefined) {
    throw validationError(`${kind} jobs require a payload`);
  }

  return JSON.stringify(normalizeJobPayload(kind, payload));
}

/**
 * Decodes a payload stored in `jobs.payload`. A malformed or kind-mismatched
 * payload is a validation error rather than being silently ignored.
 */
export function parseJobPayload(kind: string, value: string | null | undefined): JobPayload | null {
  if (!isJobKind(kind)) {
    throw validationError(`Unknown job kind "${kind}"`);
  }
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (!isPayloadJobKind(kind)) {
    throw validationError(`${kind} jobs cannot have a payload`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause) {
    throw validationError(`Stored ${kind} payload is not valid JSON`, cause);
  }

  return normalizeJobPayload(kind, parsed);
}

export function serializeJobResult(result: JobResult | undefined): string | null {
  if (result === undefined) {
    return null;
  }
  assertJobResult(result);

  return JSON.stringify(result);
}

export function parseJobResult(value: string | null | undefined): JobResult | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause) {
    throw validationError("Stored job result is not valid JSON", cause);
  }

  assertJobResult(parsed);
  return parsed;
}

function normalizeJobPayload(
  kind: Extract<JobKind, "apply" | "apt_apply">,
  value: unknown,
): JobPayload {
  if (!isRecord(value)) {
    throw validationError(`${kind} payload must be an object`);
  }
  if (value.kind !== undefined && value.kind !== kind) {
    throw validationError(`Payload kind "${String(value.kind)}" does not match job kind "${kind}"`);
  }

  if (kind === "apply") {
    if (!isInteger(value.serviceUpdatedAt) || value.serviceUpdatedAt < 0) {
      throw validationError("Apply payload serviceUpdatedAt must be a non-negative integer");
    }
    assertServiceConfig(value.configSnapshot);
  }

  assertCommandPlan(value.commandPlan);
  if (!isNonEmptyString(value.commandPlanHash)) {
    throw validationError("Payload commandPlanHash must be a non-empty string");
  }

  return { ...value, kind } as unknown as JobPayload;
}

function assertServiceConfig(value: unknown): asserts value is ServiceConfig {
  const valid = SERVICE_TYPES.some((type) => serviceConfigSchema(type).safeParse(value).success);
  if (!valid) {
    throw validationError("Apply payload configSnapshot is not a valid service config");
  }
}

function assertCommandPlan(value: unknown): asserts value is CommandPlan {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.steps)) {
    throw validationError("Payload commandPlan must be a version 1 plan");
  }

  for (const step of value.steps) {
    if (!isRecord(step)) {
      throw validationError("Command plan steps must be objects");
    }
    if (
      typeof step.phase !== "string" ||
      !(COMMAND_PHASES as readonly string[]).includes(step.phase)
    ) {
      throw validationError("Command plan step phase is invalid");
    }
    if (!isNonEmptyString(step.command)) {
      throw validationError("Command plan step command must be a non-empty string");
    }
    if (typeof step.mutating !== "boolean" || typeof step.stopOnFailure !== "boolean") {
      throw validationError("Command plan step flags must be booleans");
    }
    if (!isNonEmptyString(step.labelKey)) {
      throw validationError("Command plan step labelKey must be a non-empty string");
    }
  }
}

function assertJobResult(value: unknown): asserts value is JobResult {
  if (!isRecord(value)) {
    throw validationError("Job result must be an object");
  }

  if (
    value.phase !== undefined &&
    (typeof value.phase !== "string" ||
      !(COMMAND_PHASES as readonly string[]).includes(value.phase))
  ) {
    throw validationError("Job result phase is invalid");
  }
  if (
    value.remoteChange !== undefined &&
    (typeof value.remoteChange !== "string" || !isRemoteChange(value.remoteChange))
  ) {
    throw validationError("Job result remoteChange is invalid");
  }
  if (value.warnings !== undefined) {
    if (
      !Array.isArray(value.warnings) ||
      value.warnings.some((warning) => typeof warning !== "string")
    ) {
      throw validationError("Job result warnings must be a string array");
    }
  }
  if (value.items !== undefined) {
    if (!Array.isArray(value.items)) {
      throw validationError("Job result items must be an array");
    }
    for (const item of value.items) {
      if (!isRecord(item) || !isNonEmptyString(item.serviceId)) {
        throw validationError("Job result items must have a non-empty serviceId");
      }
      if (
        typeof item.status !== "string" ||
        !(JOB_ITEM_STATUSES as readonly string[]).includes(item.status)
      ) {
        throw validationError(`Job result item status "${String(item.status)}" is invalid`);
      }
      if (item.errorCode !== undefined && !isNonEmptyString(item.errorCode)) {
        throw validationError("Job result item errorCode must be a non-empty string");
      }
      if (item.errorMessage !== undefined && typeof item.errorMessage !== "string") {
        throw validationError("Job result item errorMessage must be a string");
      }
    }
  }
  if (value.counts !== undefined) {
    if (!isRecord(value.counts)) {
      throw validationError("Job result counts must be an object");
    }
    for (const [key, count] of Object.entries(value.counts)) {
      if (!isInteger(count) || count < 0) {
        throw validationError(`Job result count "${key}" must be a non-negative integer`);
      }
    }
  }
  if (value.recheck !== undefined) {
    if (!isRecord(value.recheck)) {
      throw validationError("Job result recheck must be an object");
    }
    if (typeof value.recheck.performed !== "boolean") {
      throw validationError("Job result recheck performed must be a boolean");
    }
    if (value.recheck.ok !== undefined && typeof value.recheck.ok !== "boolean") {
      throw validationError("Job result recheck ok must be a boolean");
    }
    if (value.recheck.errorCode !== undefined && !isNonEmptyString(value.recheck.errorCode)) {
      throw validationError("Job result recheck errorCode must be a non-empty string");
    }
    if (
      value.recheck.errorMessage !== undefined &&
      typeof value.recheck.errorMessage !== "string"
    ) {
      throw validationError("Job result recheck errorMessage must be a string");
    }
  }
}

function validationError(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("VALIDATION_ERROR", message, { cause });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

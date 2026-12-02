import { createHash } from "node:crypto";

export type CommandPhase = "preflight" | "mutate" | "postcheck";

export interface PlannedCommand {
  phase: CommandPhase;
  command: string;
  mutating: boolean;
  stopOnFailure: boolean;
  labelKey: string;
}

export interface CommandPlan {
  version: 1;
  steps: PlannedCommand[];
}

export interface CommandPreview {
  phase: CommandPhase;
  command: string;
  mutating: boolean;
  labelKey: string;
}

/**
 * Projects a command plan for display. Preview is read-only: it never executes
 * commands and never carries execution policy such as stopOnFailure.
 */
export function previewFromPlan(plan: CommandPlan): CommandPreview[] {
  return plan.steps.map(({ phase, command, mutating, labelKey }) => ({
    phase,
    command,
    mutating,
    labelKey,
  }));
}

/**
 * SHA-256 of the canonical UTF-8 JSON: object keys are sorted recursively,
 * array order is preserved, and no whitespace is emitted.
 */
export function hashCommandPlan(plan: CommandPlan): string {
  const canonical = JSON.stringify(sortKeysRecursively(plan));

  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function sortKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysRecursively);
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;

    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sortKeysRecursively(record[key])]),
    );
  }

  return value;
}

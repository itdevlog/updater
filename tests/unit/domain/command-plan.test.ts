import { describe, expect, it } from "vitest";
import type { CommandPlan } from "@/lib/domain/command-plan";
import { hashCommandPlan, previewFromPlan } from "@/lib/domain/command-plan";

// The canonical form of this plan is hand-written below and its SHA-256 digest
// was computed outside the implementation:
// {"steps":[{"command":"git status --porcelain","labelKey":"updates.git.checkDirty","mutating":false,"phase":"preflight","stopOnFailure":true},{"command":"git pull --ff-only","labelKey":"updates.git.pull","mutating":true,"phase":"mutate","stopOnFailure":true},{"command":"git rev-parse HEAD","labelKey":"updates.git.head","mutating":false,"phase":"postcheck","stopOnFailure":false}],"version":1}
const EXPECTED_HASH = "9d68f57e2593a732579a29b40b3de91285e7806b0bff119277edf9ac93b13dcb";

const plan: CommandPlan = {
  version: 1,
  steps: [
    {
      phase: "preflight",
      command: "git status --porcelain",
      mutating: false,
      stopOnFailure: true,
      labelKey: "updates.git.checkDirty",
    },
    {
      phase: "mutate",
      command: "git pull --ff-only",
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.git.pull",
    },
    {
      phase: "postcheck",
      command: "git rev-parse HEAD",
      mutating: false,
      stopOnFailure: false,
      labelKey: "updates.git.head",
    },
  ],
};

describe("hashCommandPlan", () => {
  it("hashes the canonical UTF-8 JSON with SHA-256", () => {
    expect(hashCommandPlan(plan)).toBe(EXPECTED_HASH);
    expect(hashCommandPlan(plan)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable regardless of object key insertion order", () => {
    const reordered: CommandPlan = {
      steps: plan.steps.map((step) => ({
        stopOnFailure: step.stopOnFailure,
        labelKey: step.labelKey,
        mutating: step.mutating,
        command: step.command,
        phase: step.phase,
      })),
      version: 1,
    };

    expect(hashCommandPlan(reordered)).toBe(hashCommandPlan(plan));
  });

  it("changes when a preflight command becomes a mutate command", () => {
    const changed: CommandPlan = {
      version: 1,
      steps: plan.steps.map((step, index) =>
        index === 0 ? { ...step, phase: "mutate" as const, mutating: true } : step,
      ),
    };

    expect(hashCommandPlan(changed)).not.toBe(hashCommandPlan(plan));
  });

  it("preserves array order in the hash", () => {
    const reversed: CommandPlan = { version: 1, steps: [...plan.steps].reverse() };

    expect(hashCommandPlan(reversed)).not.toBe(hashCommandPlan(plan));
  });
});

describe("previewFromPlan", () => {
  it("displays every step in order as a marked group without execution details", () => {
    expect(previewFromPlan(plan)).toEqual([
      {
        phase: "preflight",
        command: "git status --porcelain",
        mutating: false,
        labelKey: "updates.git.checkDirty",
      },
      {
        phase: "mutate",
        command: "git pull --ff-only",
        mutating: true,
        labelKey: "updates.git.pull",
      },
      {
        phase: "postcheck",
        command: "git rev-parse HEAD",
        mutating: false,
        labelKey: "updates.git.head",
      },
    ]);
  });

  it("keeps mutating commands in a distinct explicitly marked group", () => {
    const preview = previewFromPlan(plan);

    expect(preview.filter((item) => item.mutating).map((item) => item.command)).toEqual([
      "git pull --ff-only",
    ]);
    expect(preview.filter((item) => !item.mutating).map((item) => item.phase)).toEqual([
      "preflight",
      "postcheck",
    ]);
  });

  it("only maps the plan and never mutates or executes it", () => {
    const frozen = deepFreeze(structuredClone(plan));

    expect(() => previewFromPlan(frozen)).not.toThrow();
    expect(previewFromPlan(frozen)).toHaveLength(plan.steps.length);
    expect(frozen).toEqual(plan);
  });
});

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

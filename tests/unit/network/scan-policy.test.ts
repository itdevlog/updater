import { describe, expect, it } from "vitest";
import { ScanGate } from "@/lib/network/scan-policy";

describe("ScanGate", () => {
  it("allows only one scan at a time", () => {
    const gate = new ScanGate({ now: () => 1_000 });

    expect(gate.tryStart()).toBe(true);
    expect(gate.tryStart()).toBe(false);
    expect(gate.active).toBe(true);
  });

  it("rejects a new scan during the three-second cooldown", () => {
    let now = 1_000;
    const gate = new ScanGate({ now: () => now });

    expect(gate.tryStart()).toBe(true);
    gate.finish();

    now = 3_999;
    expect(gate.tryStart()).toBe(false);

    now = 4_000;
    expect(gate.tryStart()).toBe(true);
  });

  it("releases the active slot after a failure", () => {
    const gate = new ScanGate({ now: () => 1_000 });

    expect(gate.tryStart()).toBe(true);
    gate.finish();

    expect(gate.active).toBe(false);
  });

  it("can be reset for a fresh process state", () => {
    const gate = new ScanGate({ now: () => 1_000 });

    expect(gate.tryStart()).toBe(true);
    gate.finish();
    gate.reset();

    expect(gate.active).toBe(false);
    expect(gate.tryStart()).toBe(true);
  });
});

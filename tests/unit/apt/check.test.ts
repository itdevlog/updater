import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyApt, buildAptPlan, checkApt, previewApt } from "@/lib/apt";
import { previewFromPlan } from "@/lib/domain/command-plan";
import type { FakeCommandRule } from "../../helpers/fake-executor";
import { fakeCtx } from "../../helpers/fake-executor";

function fixture(name: string): string {
  return readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8");
}

const LOCK_MESSAGE =
  "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 42 (apt-get)";

function successRules(
  overrides: {
    reboot?: FakeCommandRule;
    update?: FakeCommandRule;
    simulate?: FakeCommandRule;
  } = {},
): FakeCommandRule[] {
  return [
    [/sudo -n true/, { code: 0 }],
    overrides.update ?? [/apt-get update/, { code: 0 }],
    overrides.simulate ?? [/apt-get -s upgrade/, { stdout: fixture("apt/simulation.txt") }],
    overrides.reboot ?? [/reboot-required/, { code: 1 }],
  ];
}

describe("checkApt", () => {
  it("runs the confirmed apt sequence and parses upgrades", async () => {
    const ctx = fakeCtx({ commands: successRules() });

    const result = await checkApt(ctx);

    expect(result).toMatchObject({ rebootRequired: false });
    expect(result.errorCode).toBeUndefined();
    expect(result.packages).toHaveLength(3);
    expect(result.packages[1]).toMatchObject({ package: "libssl3", isSecurity: true });
    expect(ctx.commands).toEqual([
      "sudo -n true",
      "sudo -n env LC_ALL=C apt-get update",
      "sudo -n env LC_ALL=C apt-get -s upgrade",
      "test -f /var/run/reboot-required",
    ]);
  });

  it("does not use sudo when the SSH user is root", async () => {
    const ctx = fakeCtx({
      isRoot: true,
      commands: [
        [/^true$/, { code: 0 }],
        [/env LC_ALL=C apt-get update/, { code: 0 }],
        [/env LC_ALL=C apt-get -s upgrade/, { stdout: fixture("apt/simulation.txt") }],
        [/reboot-required/, { code: 1 }],
      ],
    });

    await checkApt(ctx);

    expect(ctx.commands[0]).toBe("true");
    expect(ctx.commands.some((command) => command.includes("sudo"))).toBe(false);
  });

  it("reports SUDO_REQUIRED before update when the sudo preflight fails", async () => {
    const ctx = fakeCtx({
      commands: [[/sudo -n true/, { code: 1, stderr: "sudo: a password is required" }]],
    });

    const result = await checkApt(ctx);

    expect(result).toMatchObject({ packages: [], errorCode: "SUDO_REQUIRED" });
    expect(result.errorMessage).toContain("sudo");
    expect(ctx.commands).toEqual(["sudo -n true"]);
  });

  it("maps an apt lock failure to APT_LOCKED", async () => {
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get update/, { code: 100, stderr: LOCK_MESSAGE }],
      ],
    });

    const result = await checkApt(ctx);

    expect(result).toMatchObject({ packages: [], rebootRequired: false, errorCode: "APT_LOCKED" });
    expect(ctx.commands).toHaveLength(2);
  });

  it("maps an ordinary update failure to APT_FAILED without claiming there are no updates", async () => {
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get update/, { code: 100, stderr: "E: Failed to fetch http://example.test" }],
      ],
    });

    const result = await checkApt(ctx);

    expect(result).toMatchObject({ packages: [], errorCode: "APT_FAILED" });
  });

  it("treats truncated simulation output as an incomplete snapshot", async () => {
    const ctx = fakeCtx({
      commands: successRules({
        simulate: [/apt-get -s upgrade/, { stdout: "Inst", truncated: true }],
      }),
    });

    const result = await checkApt(ctx);

    expect(result.errorCode).toBe("APT_FAILED");
  });

  it("reads the reboot-required marker", async () => {
    const ctx = fakeCtx({
      commands: successRules({ reboot: [/reboot-required/, { code: 0 }] }),
    });

    const result = await checkApt(ctx);

    expect(result.rebootRequired).toBe(true);
  });
});

describe("apt plans", () => {
  it("builds the exact safe upgrade command without dist-upgrade, autoremove, or reboot", () => {
    const plan = buildAptPlan({ isRoot: false });
    const command = plan.steps.map((step) => step.command).join(" ");

    expect(command).toContain("DEBIAN_FRONTEND=noninteractive");
    expect(command).toContain("LC_ALL=C apt-get -y");
    expect(command).toContain("-o Dpkg::Options::=--force-confdef");
    expect(command).toContain("-o Dpkg::Options::=--force-confold");
    expect(command).toContain("upgrade");
    expect(command).not.toContain("dist-upgrade");
    expect(command).not.toContain("autoremove");
    expect(command).not.toContain("reboot");
  });

  it("previews exactly the plan it would execute", () => {
    const plan = buildAptPlan({ isRoot: false });
    const preview = previewApt({ isRoot: false });

    expect(preview).toEqual(previewFromPlan(plan));
    expect(preview.map((item) => item.command)).toEqual(plan.steps.map((step) => step.command));
  });

  it("keeps one immutable plan with explicit root and non-root branches", () => {
    const preview = previewApt({ isRoot: true });
    const rootPlan = buildAptPlan({ isRoot: true });

    expect(rootPlan).toEqual(buildAptPlan({ isRoot: false }));
    expect(rootPlan.steps.every((step) => step.command.includes('if [ "$(id -u)" -eq 0 ]'))).toBe(
      true,
    );
    expect(preview.some((item) => item.command.includes("else sudo -n "))).toBe(true);
  });
});

describe("applyApt", () => {
  it("executes exactly the supplied immutable plan and reports a confirmed change", async () => {
    const plan = buildAptPlan({ isRoot: false });
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get -y/, { code: 0, stdout: "upgraded" }],
      ],
    });

    const result = await applyApt(ctx, plan);

    expect(result).toMatchObject({ success: true, phase: "complete", remoteChange: "confirmed" });
    expect(ctx.executor.streamedCommands).toEqual(plan.steps.map((step) => step.command));
  });

  it("reports SUDO_REQUIRED during preflight without attempting the upgrade", async () => {
    const plan = buildAptPlan({ isRoot: false });
    const ctx = fakeCtx({
      commands: [[/sudo -n true/, { code: 1, stderr: "sudo: a password is required" }]],
    });

    const result = await applyApt(ctx, plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "SUDO_REQUIRED",
      phase: "preflight",
      remoteChange: "none",
    });
    expect(ctx.executor.streamedCommands).toEqual([plan.steps[0]?.command]);
  });

  it("maps an apt lock failure to APT_LOCKED without claiming a remote change", async () => {
    const plan = buildAptPlan({ isRoot: false });
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get -y/, { code: 100, stderr: LOCK_MESSAGE }],
      ],
    });

    const result = await applyApt(ctx, plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "APT_LOCKED",
      phase: "mutate",
      remoteChange: "none",
    });
  });

  it("reports a disconnect during upgrade as possible and never retries the command", async () => {
    const plan = buildAptPlan({ isRoot: false });
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/\bupgrade\b/, () => Promise.reject(new Error("connection lost"))],
      ],
    });

    const result = await applyApt(ctx, plan);

    expect(result).toMatchObject({
      success: false,
      errorCode: "APT_FAILED",
      phase: "mutate",
      remoteChange: "possible",
    });
    expect(
      ctx.commands.filter(
        (command) => command.includes("apt-get -y") && command.includes("upgrade"),
      ),
    ).toHaveLength(1);
  });
});

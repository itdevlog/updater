import { describe, expect, it } from "vitest";

import { applyApt, buildAptUpgradeCommand, checkApt, previewApt } from "@/lib/apt";
import { UpdaterError } from "@/lib/errors";

import { fakeCtx } from "../../helpers/fake-executor";
import { FakeLogSink } from "../../helpers/fake-log";

const UPGRADE_COMMAND =
  "sudo -n env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get -y " +
  "-o Dpkg::Options::=--force-confdef " +
  "-o Dpkg::Options::=--force-confold upgrade";

const SIMULATION = [
  "Inst curl [8.5.0] (8.6.0 Debian:12.5/stable-security [amd64])",
  "Inst vim [2.0] (2.1 Debian:12.5/stable [amd64])",
].join("\n");

describe("checkApt", () => {
  it("checks sudo, refreshes the index, simulates the upgrade, and reads the reboot flag", async () => {
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get update/, { code: 0 }],
        [/apt-get -s upgrade/, { stdout: `${SIMULATION}\n`, code: 0 }],
        [/reboot-required/, { code: 0 }],
      ],
    });

    const result = await checkApt(ctx);

    expect(result).toEqual({
      packages: [
        { package: "curl", currentVersion: "8.5.0", newVersion: "8.6.0", isSecurity: true },
        { package: "vim", currentVersion: "2.0", newVersion: "2.1", isSecurity: false },
      ],
      rebootRequired: true,
    });

    expect(ctx.commands).toEqual([
      "sudo -n true",
      "sudo -n env LC_ALL=C apt-get update",
      "sudo -n env LC_ALL=C apt-get -s upgrade",
      "test -f /var/run/reboot-required",
    ]);

    for (const call of ctx.executor.calls) {
      expect(call.options?.timeoutMs).toBe(300_000);
    }
  });

  it("skips sudo when the SSH user is root", async () => {
    const ctx = fakeCtx({
      isRoot: true,
      commands: [
        [/apt-get update/, { code: 0 }],
        [/apt-get -s upgrade/, { stdout: SIMULATION, code: 0 }],
        [/reboot-required/, { code: 1 }],
      ],
    });

    const result = await checkApt(ctx);

    expect(result.rebootRequired).toBe(false);
    expect(result.packages).toHaveLength(2);
    expect(ctx.commands[0]).toBe("env LC_ALL=C apt-get update");
    expect(ctx.commands.some((command) => command.startsWith("sudo "))).toBe(false);
  });

  it("reports APT_LOCKED when apt-get update cannot take the lock", async () => {
    const result = await checkApt(
      fakeCtx({
        commands: [
          [
            /apt-get update/,
            {
              stderr:
                "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 1234 (apt-get)",
              code: 100,
            },
          ],
        ],
      }),
    );

    expect(result.errorCode).toBe("APT_LOCKED");
    expect(result.packages).toEqual([]);
    expect(result.rebootRequired).toBe(false);
    expect(result.errorMessage).toContain("apt-get update");
  });

  it("reports APT_LOCKED when the simulation cannot take the lock", async () => {
    const result = await checkApt(
      fakeCtx({
        commands: [
          [/sudo -n true/, { code: 0 }],
          [/apt-get update/, { code: 0 }],
          [/apt-get -s upgrade/, { stderr: "E: Could not get lock /var/lib/dpkg/lock", code: 100 }],
        ],
      }),
    );

    expect(result.errorCode).toBe("APT_LOCKED");
  });

  it("reports SUDO_REQUIRED when passwordless sudo is missing", async () => {
    const ctx = fakeCtx({
      commands: [[/sudo -n true/, { stderr: "sudo: a password is required", code: 1 }]],
    });

    const result = await checkApt(ctx);

    expect(result.errorCode).toBe("SUDO_REQUIRED");
    expect(result.packages).toEqual([]);
    expect(ctx.commands).toEqual(["sudo -n true"]);
  });

  it("reports APT_FAILED for other update and simulation failures", async () => {
    const updateFailed = await checkApt(
      fakeCtx({
        commands: [[/apt-get update/, { stderr: "E: Failed to fetch some archives", code: 100 }]],
      }),
    );
    expect(updateFailed.errorCode).toBe("APT_FAILED");

    const simulateFailed = await checkApt(
      fakeCtx({
        commands: [
          [/apt-get update/, { code: 0 }],
          [/apt-get -s upgrade/, { stderr: "E: Unable to satisfy dependencies", code: 100 }],
        ],
      }),
    );
    expect(simulateFailed.errorCode).toBe("APT_FAILED");
  });

  it("reports APT_FAILED when the simulation cannot be parsed", async () => {
    const result = await checkApt(
      fakeCtx({
        commands: [
          [/apt-get update/, { code: 0 }],
          [/apt-get -s upgrade/, { stdout: "Inst broken\n", code: 0 }],
        ],
      }),
    );

    expect(result.errorCode).toBe("APT_FAILED");
    expect(result.errorMessage).toContain("parse");
  });

  it("propagates cancellation instead of turning it into an apt error", async () => {
    const controller = new AbortController();
    controller.abort(new UpdaterError("COMMAND_TIMEOUT", "timed out"));

    await expect(checkApt(fakeCtx({ signal: controller.signal }))).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });
  });
});

describe("applyApt", () => {
  it("runs the exact noninteractive upgrade command once", async () => {
    const ctx = fakeCtx({
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get -y/, { stdout: "Setting up curl...\n", code: 0 }],
      ],
    });
    const log = ctx.log as FakeLogSink;

    const result = await applyApt(ctx);

    expect(result).toEqual({ success: true });
    expect(ctx.commands).toEqual(["sudo -n true", UPGRADE_COMMAND]);
    expect(log.commands).toContain(UPGRADE_COMMAND);
    expect(ctx.executor.calls[1]?.options?.timeoutMs).toBe(300_000);

    expect(UPGRADE_COMMAND).toContain("DEBIAN_FRONTEND=noninteractive");
    expect(UPGRADE_COMMAND).toContain("--force-confdef");
    expect(UPGRADE_COMMAND).toContain("--force-confold");
    expect(UPGRADE_COMMAND).not.toContain("dist-upgrade");
    expect(UPGRADE_COMMAND).not.toContain("autoremove");
    expect(UPGRADE_COMMAND).not.toContain("reboot");
  });

  it("uses the 3600 s apply budget when the context supplies it", async () => {
    const ctx = fakeCtx({
      timeoutMs: 3_600_000,
      commands: [
        [/sudo -n true/, { code: 0 }],
        [/apt-get -y/, { code: 0 }],
      ],
    });

    await applyApt(ctx);

    expect(ctx.executor.calls[1]?.options?.timeoutMs).toBe(3_600_000);
  });

  it("reports APT_LOCKED on a locked upgrade", async () => {
    const result = await applyApt(
      fakeCtx({
        commands: [
          [/sudo -n true/, { code: 0 }],
          [
            /apt-get -y/,
            {
              stderr: "E: Could not get lock /var/lib/dpkg/lock-frontend",
              code: 100,
            },
          ],
        ],
      }),
    );

    expect(result).toMatchObject({ success: false, errorCode: "APT_LOCKED" });
  });

  it("reports SUDO_REQUIRED when sudo is unavailable", async () => {
    const result = await applyApt(
      fakeCtx({
        commands: [[/sudo -n true/, { stderr: "sudo: a password is required", code: 1 }]],
      }),
    );

    expect(result).toMatchObject({ success: false, errorCode: "SUDO_REQUIRED" });
  });

  it("reports APT_FAILED for other upgrade failures", async () => {
    const result = await applyApt(
      fakeCtx({
        commands: [
          [/sudo -n true/, { code: 0 }],
          [
            /apt-get -y/,
            { stderr: "E: Sub-process /usr/bin/dpkg returned an error code", code: 100 },
          ],
        ],
      }),
    );

    expect(result).toMatchObject({ success: false, errorCode: "APT_FAILED" });
  });

  it("propagates cancellation", async () => {
    const controller = new AbortController();
    controller.abort(new UpdaterError("COMMAND_TIMEOUT", "timed out"));

    await expect(applyApt(fakeCtx({ signal: controller.signal }))).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });
  });
});

describe("previewApt", () => {
  it("shows sudo verification and the exact upgrade with config-file flags", () => {
    const commands = previewApt({ isRoot: false }).map((item) => item.command);
    const joined = commands.join(" ");

    expect(joined).toContain("sudo -n true");
    expect(joined).toContain("--force-confdef");
    expect(joined).toContain("--force-confold");
    expect(joined).toContain("DEBIAN_FRONTEND=noninteractive");
    expect(joined).not.toContain("dist-upgrade");
    expect(joined).not.toContain("autoremove");
    expect(commands).toContain(UPGRADE_COMMAND);
  });

  it("omits sudo for root hosts", () => {
    const commands = previewApt({ isRoot: true }).map((item) => item.command);

    expect(commands.every((command) => !command.includes("sudo -n"))).toBe(true);
    expect(commands).toContain(
      "env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get -y " +
        "-o Dpkg::Options::=--force-confdef " +
        "-o Dpkg::Options::=--force-confold upgrade",
    );
  });

  it("builds the same upgrade command used by apply", () => {
    expect(buildAptUpgradeCommand(false)).toBe(UPGRADE_COMMAND);
    expect(buildAptUpgradeCommand(true)).toBe(UPGRADE_COMMAND.replace("sudo -n ", ""));
  });
});

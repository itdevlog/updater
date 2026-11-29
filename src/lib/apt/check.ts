import type { CommandPreview } from "@/lib/updaters/types";
import type { ExecContext } from "@/lib/ssh/types";

import {
  APT_REBOOT_PROBE_COMMAND,
  buildAptSimulationCommand,
  buildAptUpdateCommand,
  buildAptUpgradeCommand,
  classifyAptFailure,
  errorText,
  runAptCommand,
  sudoFailure,
  thrownAptFailure,
  type AptFailure,
} from "./commands";
import { parseAptSimulation } from "./parsers";
import type { AptCheckResult } from "./types";

function errorResult(failure: AptFailure): AptCheckResult {
  return {
    packages: [],
    rebootRequired: false,
    errorCode: failure.code,
    errorMessage: failure.message,
  };
}

async function readRebootRequired(ctx: ExecContext): Promise<boolean> {
  const result = await runAptCommand(ctx, APT_REBOOT_PROBE_COMMAND);
  return result.code === 0;
}

/**
 * Checks pending apt upgrades on a Debian/Ubuntu host.
 *
 * 1. Verifies passwordless sudo (skipped for root).
 * 2. Refreshes the package index with `apt-get update`.
 * 3. Simulates the upgrade and parses `Inst` lines.
 * 4. Reads `/var/run/reboot-required`.
 *
 * Expected apt failures (lock, missing sudo, nonzero commands) are returned as
 * `errorCode` so the job handler can fail the job and still stamp check times.
 * Cancellation is rethrown; other errors become an error result.
 */
export async function checkApt(ctx: ExecContext): Promise<AptCheckResult> {
  try {
    const sudo = await sudoFailure(ctx);
    if (sudo !== null) {
      return errorResult(sudo);
    }

    const update = await runAptCommand(ctx, buildAptUpdateCommand(ctx.isRoot));
    if (update.code !== 0) {
      return errorResult(classifyAptFailure(update, "apt-get update"));
    }

    const simulation = await runAptCommand(ctx, buildAptSimulationCommand(ctx.isRoot));
    if (simulation.code !== 0) {
      return errorResult(classifyAptFailure(simulation, "apt-get -s upgrade"));
    }

    let packages: AptCheckResult["packages"];
    try {
      packages = parseAptSimulation(simulation.stdout);
    } catch (error) {
      if (ctx.signal.aborted) {
        throw error;
      }
      return errorResult({
        code: "APT_FAILED",
        message: `failed to parse apt-get -s upgrade output: ${errorText(error)}`,
      });
    }

    return { packages, rebootRequired: await readRebootRequired(ctx) };
  } catch (error) {
    return errorResult(thrownAptFailure(ctx, error));
  }
}

/**
 * Returns the command sequence for an apt apply. The post-apply `checkApt`
 * repeats the passwordless-sudo probe; it is shown once here so the preview
 * stays readable rather than claiming to be a literal transcript.
 */
export function previewApt({ isRoot }: { isRoot: boolean }): CommandPreview[] {
  const steps: CommandPreview[] = [];

  if (!isRoot) {
    steps.push({ label: "Verify passwordless sudo", command: "sudo -n true" });
  }
  steps.push({
    label: "Upgrade installed packages",
    command: buildAptUpgradeCommand(isRoot),
  });
  steps.push({
    label: "Refresh package index after upgrade",
    command: buildAptUpdateCommand(isRoot),
  });
  steps.push({
    label: "Check remaining package updates",
    command: buildAptSimulationCommand(isRoot),
  });
  steps.push({
    label: "Check reboot requirement",
    command: APT_REBOOT_PROBE_COMMAND,
  });

  return steps;
}

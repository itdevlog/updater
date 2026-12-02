import {
  previewFromPlan,
  type CommandPlan,
  type CommandPreview,
  type PlannedCommand,
} from "@/lib/domain/command-plan";
import { privilegedCommand } from "@/lib/domain/command";
import type { ErrorCode } from "@/lib/errors";
import type { ExecContext, ExecResult } from "@/lib/ssh/types";
import { updaterExecOptions } from "@/lib/updaters/types";
import { isAptLockError, parseAptSimulation } from "./parsers";
import type { AptCheckResult, AptPlanInput } from "./types";

const SUDO = "sudo -n ";
const APT_ENV = "env LC_ALL=C apt-get";
const REBOOT_MARKER = "/var/run/reboot-required";

/**
 * Reads the current apt state. Every remote command is read-only. The returned
 * snapshot is complete only when all four commands succeed; otherwise the
 * result carries an error and the caller must keep the previous snapshot.
 */
export async function checkApt(ctx: ExecContext): Promise<AptCheckResult> {
  const sudo = ctx.isRoot ? "" : SUDO;

  const preflight = await runCommand(ctx, `${sudo}true`);
  if (!isUsable(preflight)) {
    return failure("SUDO_REQUIRED", "Passwordless sudo is required to check apt updates");
  }

  const update = await runCommand(ctx, `${sudo}${APT_ENV} update`);
  if (!isUsable(update)) {
    return commandFailure("apt-get update", update);
  }

  const simulation = await runCommand(ctx, `${sudo}${APT_ENV} -s upgrade`);
  if (!isUsable(simulation)) {
    return commandFailure("apt-get -s upgrade", simulation);
  }

  const reboot = await runCommand(ctx, `test -f ${REBOOT_MARKER}`);
  if (reboot === null || reboot.truncated === true || (reboot.code !== 0 && reboot.code !== 1)) {
    return commandFailure("reboot-required check", reboot);
  }

  return {
    packages: parseAptSimulation(simulation.stdout),
    rebootRequired: reboot.code === 0,
  };
}

/**
 * Builds the immutable apt upgrade plan. It deliberately never contains
 * dist-upgrade, autoremove, or a reboot. Every mutating command selects the root
 * or sudo branch on the remote host, so the same plan is valid on both.
 */
export function buildAptPlan(_input?: AptPlanInput): CommandPlan {
  void _input;
  const steps: PlannedCommand[] = [
    {
      phase: "preflight",
      command: privilegedCommand("true"),
      mutating: false,
      stopOnFailure: true,
      labelKey: "updates.apt.sudo",
    },
    {
      phase: "mutate",
      command: privilegedCommand(
        "env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get -y " +
          "-o Dpkg::Options::=--force-confdef " +
          "-o Dpkg::Options::=--force-confold upgrade",
      ),
      mutating: true,
      stopOnFailure: true,
      labelKey: "updates.apt.upgrade",
    },
  ];

  return { version: 1, steps };
}

/** Read-only projection of the exact plan that `applyApt` will execute. */
export function previewApt(input?: AptPlanInput): CommandPreview[] {
  return previewFromPlan(buildAptPlan(input));
}

async function runCommand(ctx: ExecContext, command: string): Promise<ExecResult | null> {
  try {
    return await ctx.executor.exec(command, updaterExecOptions(ctx));
  } catch {
    return null;
  }
}

function commandFailure(label: string, result: ExecResult | null): AptCheckResult {
  const output = result === null ? "" : `${result.stderr}\n${result.stdout}`;
  if (isAptLockError(output)) {
    return failure("APT_LOCKED", "apt is locked by another process");
  }
  if (result?.truncated === true) {
    return failure("APT_FAILED", `${label} output was truncated; the apt snapshot is incomplete`);
  }

  return failure("APT_FAILED", `${label} failed`);
}

function failure(errorCode: ErrorCode, errorMessage: string): AptCheckResult {
  return { packages: [], rebootRequired: false, errorCode, errorMessage };
}

function isUsable(result: ExecResult | null): result is ExecResult {
  return result !== null && result.code === 0 && result.truncated !== true;
}

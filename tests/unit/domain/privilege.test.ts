import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { privilegedCommand } from "@/lib/domain/command";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function fakeBin(uid: number): { directory: string; sudoLog: string } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "updater-privilege-"));
  directories.push(directory);
  const sudoLog = path.join(directory, "sudo.log");

  fs.writeFileSync(path.join(directory, "id"), `#!/bin/sh\nprintf '%s\\n' '${uid}'\n`, {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(directory, "sudo"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${sudoLog}'\nshift\nexec "$@"\n`,
    { mode: 0o755 },
  );

  return { directory, sudoLog };
}

function run(command: string, directory: string): string {
  return execFileSync("bash", ["-c", command], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${directory}:${process.env.PATH ?? ""}` },
  });
}

describe("privilegedCommand", () => {
  it("runs the command directly when id -u is zero and never invokes sudo", () => {
    const { directory, sudoLog } = fakeBin(0);

    expect(run(privilegedCommand("printf '%s' root-branch"), directory)).toBe("root-branch");
    expect(fs.existsSync(sudoLog)).toBe(false);
  });

  it("uses sudo -n when id -u is non-zero", () => {
    const { directory, sudoLog } = fakeBin(1000);

    expect(run(privilegedCommand("printf '%s' non-root-branch"), directory)).toBe(
      "non-root-branch",
    );
    expect(fs.readFileSync(sudoLog, "utf8").trim()).toBe("-n printf %s non-root-branch");
  });
});

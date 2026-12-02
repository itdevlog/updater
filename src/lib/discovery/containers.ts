import { parseDockerPs } from "@/lib/discovery/parsers/docker";
import type { ContainerInfo, ScanCoverage } from "@/lib/discovery/types";
import type { ExecContext } from "@/lib/ssh/types";
import { discoveryCommand, discoveryExecOptions } from "./environment";

export interface ContainerDiscovery {
  containers: ContainerInfo[];
  coverage: ScanCoverage;
  warnings: string[];
}

/** Discovers every container; compose-labelled ones are filtered during dedup. */
export async function discoverContainers(ctx: ExecContext): Promise<ContainerDiscovery> {
  try {
    const result = await ctx.executor.exec(
      discoveryCommand("docker ps -a --format '{{json .}}'"),
      discoveryExecOptions(ctx),
    );

    if (result.code !== 0) {
      return {
        containers: [],
        coverage: { status: "failed" },
        warnings: [
          `container: docker ps failed with exit code ${result.code}${
            result.stderr.trim().length > 0 ? `: ${result.stderr.trim()}` : ""
          }`,
        ],
      };
    }

    const parsed = inspectDockerPsOutput(result.stdout);
    const warnings: string[] = [];

    if (result.truncated === true) {
      warnings.push("container: docker ps output was truncated");
    }
    if (parsed.dropped > 0) {
      warnings.push(
        `container: docker ps dropped ${parsed.dropped} malformed container row(s) (invalid JSON or missing fields)`,
      );
    }

    return {
      containers: parsed.containers,
      coverage: { status: warnings.length > 0 ? "partial" : "complete" },
      warnings,
    };
  } catch (error) {
    return {
      containers: [],
      coverage: { status: "failed" },
      warnings: [`container: docker ps failed: ${errorMessage(error)}`],
    };
  }
}

function inspectDockerPsOutput(text: string): { containers: ContainerInfo[]; dropped: number } {
  let objectRows = 0;
  let invalidRows = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("CONTAINER ID")) {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        objectRows += 1;
      } else {
        invalidRows += 1;
      }
    } catch {
      invalidRows += 1;
    }
  }

  const containers = parseDockerPs(text);
  return {
    containers,
    dropped: invalidRows + Math.max(0, objectRows - containers.length),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

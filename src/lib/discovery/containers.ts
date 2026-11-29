import { shellQuote } from "@/lib/domain/command";
import type { ExecContext } from "@/lib/ssh/types";

import { requireSuccess } from "./exec";
import { parseDockerPs } from "./parsers/docker";
import type { ContainerInfo } from "./types";

/**
 * Lists all containers, including stopped ones, so a stopped service does not
 * silently disappear from discovery. Compose-labelled rows are filtered during
 * deduplication, not here.
 */
export async function discoverContainers(ctx: ExecContext): Promise<ContainerInfo[]> {
  const result = await requireSuccess(
    ctx,
    `docker ps -a --format ${shellQuote("{{json .}}")}`,
    "docker ps",
  );
  return parseDockerPs(result.stdout);
}

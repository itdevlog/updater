import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import type { ExecContext } from "@/lib/ssh/types";
import { DEFAULT_MAX_OUTPUT_BYTES } from "@/lib/ssh/types";

import { runDiscoveryCommand } from "./exec";
import type { FileProbe } from "./types";

/**
 * Adapts the SSH executor to the read-only `FileProbe` used by strategy
 * inference. `exists` uses a quoted `test -e`; `read` goes through SFTP.
 */
export function executorFileProbe(ctx: ExecContext): FileProbe {
  return {
    async exists(path: string): Promise<boolean> {
      const safePath = assertSafeAbsolutePath(path, "file probe path");
      const result = await runDiscoveryCommand(ctx, `test -e ${shellQuote(safePath)}`);
      return result.code === 0;
    },

    read(path: string, maxBytes = DEFAULT_MAX_OUTPUT_BYTES): Promise<string> {
      const safePath = assertSafeAbsolutePath(path, "file probe path");
      return ctx.executor.readFile(safePath, maxBytes);
    },
  };
}

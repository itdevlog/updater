import type { ServerDto } from "./types";

export type PatchConfirmOutcome =
  | { patched: ServerDto; confirm: "pending" }
  | { patched: ServerDto; confirm: "confirmed"; confirmed: ServerDto }
  | { patched: ServerDto; confirm: "failed" };

/** Replaces an existing server row by id or inserts it in stable name order. */
export function upsertServer(servers: ServerDto[], server: ServerDto): ServerDto[] {
  const exists = servers.some((current) => current.id === server.id);

  if (exists) {
    return servers.map((current) => (current.id === server.id ? server : current));
  }

  return [...servers, server].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

/**
 * The visible edit result. A failed confirm must never restore the previous
 * confirmed row: the already-patched identity (with its cleared fingerprint)
 * remains the source of truth until a new probe/confirm succeeds.
 */
export function serverAfterPatchConfirm(outcome: PatchConfirmOutcome): ServerDto {
  return outcome.confirm === "confirmed" ? outcome.confirmed : outcome.patched;
}

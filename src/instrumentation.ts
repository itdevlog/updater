export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  // Database, WAL, and key material must never be group/world accessible.
  process.umask(0o077);

  if (process.env.NEXT_PHASE === "phase-production-build") {
    return;
  }

  // Keep the Node-only SQLite/SSH imports out of the edge compilation graph.
  const { startRuntime } = await import("@/lib/runtime");
  await startRuntime();
}

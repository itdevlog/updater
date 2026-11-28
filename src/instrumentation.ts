/**
 * Next.js instrumentation hook. The worker and SQLite are Node-only, so Edge
 * runtimes are skipped, and `next build` must not open a database or start a
 * timer while collecting page data. The runtime is imported lazily so an Edge
 * compilation never pulls in native modules.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return;
  }

  const { startRuntime } = await import("@/lib/runtime");
  await startRuntime();
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Database, WAL, and key material must never be group/world accessible.
    process.umask(0o077);
  }
}

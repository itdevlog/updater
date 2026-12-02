/**
 * Pure POSIX shell quoting. Kept free of Node built-ins so the same helper can
 * be shared by the domain command builders and client-side config diffing.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

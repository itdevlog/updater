export interface ExecResult {
  stdout: string;
  stderr: string;
  /**
   * Shell-style exit code. Signal termination is never reported as `0`:
   * known signals use `128 + signal number` (for example SIGKILL → 137),
   * unknown signals use `255`.
   */
  code: number;
  /**
   * True when the byte limit dropped stdout or stderr bytes. Callers must not
   * treat the captured output as complete when this flag is set.
   */
  truncated?: boolean;
}

export interface ExecOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Optional caller abort; closing the executor settles pending work once. */
  signal?: AbortSignal;
}

export interface LogSink {
  info(message: string): void;
  stdout(chunk: string): void;
  stderr(chunk: string): void;
  command(command: string): void;
}

export interface RemoteExecutor {
  readonly isRoot: boolean;
  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;
  stream(command: string, sink: LogSink, opts?: ExecOptions): Promise<ExecResult>;
  readFile(path: string, maxBytes?: number): Promise<string>;
  close(): void;
}

export interface ExecContext {
  executor: RemoteExecutor;
  isRoot: boolean;
  arch: string;
  log: LogSink;
  timeoutMs: number;
  signal: AbortSignal;
}

export type ServerAuthMethod = "key" | "password";

/**
 * The connection fields needed to reach a configured server. `password` is the
 * decrypted plaintext and exists only in memory directly before connecting.
 * Password auth never reads a key file; key auth never uses `password`.
 */
export interface ServerConnectionInput {
  host: string;
  port: number;
  username: string;
  /** Defaults to key for compatibility with existing callers. */
  authMethod?: ServerAuthMethod;
  keyFile?: string | null;
  password?: string;
}

export interface KeyFile {
  name: string;
}

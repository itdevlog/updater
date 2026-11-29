/** Default TCP/handshake timeout for opening an SSH connection. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** Default per-command timeout when the caller does not provide one. */
export const DEFAULT_EXEC_TIMEOUT_MS = 30_000;

/** Default cap for captured command output and remote file reads (1 MiB). */
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface ExecOptions {
  timeoutMs?: number;
  /**
   * Maximum number of bytes captured (and forwarded) per output stream.
   * Additional bytes are discarded.
   */
  maxBytes?: number;
  /** Optional abort signal for this command. */
  signal?: AbortSignal;
}

/** Receives live command output. Implemented by the job log writer. */
export interface LogSink {
  info(message: string): void;
  stdout(chunk: string): void;
  stderr(chunk: string): void;
  command(command: string): void;
}

export interface RemoteExecutor {
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  stream(command: string, sink: LogSink, options?: ExecOptions): Promise<ExecResult>;
  readFile(path: string, maxBytes?: number, options?: ExecOptions): Promise<string>;
  isRoot: boolean;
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

export interface ServerConnectionInput {
  host: string;
  port: number;
  username: string;
  keyFile: string;
}

export interface KeyFile {
  name: string;
  size: number;
  modifiedAt: number;
}

export interface ServerConnectionDeps {
  keysDir: string;
  connectTimeoutMs?: number;
}

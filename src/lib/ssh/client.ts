import { Client, type ClientChannel, type SFTPWrapper } from "ssh2";
import type { Readable } from "node:stream";
import { shellQuote } from "@/lib/domain/command";
import { UpdaterError, type ErrorCode } from "@/lib/errors";
import type { ExecOptions, ExecResult, LogSink, RemoteExecutor } from "./types";

const DEFAULT_EXEC_TIMEOUT_MS = 300_000;
const MAX_EXEC_TIMEOUT_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_MAX_BYTES = 1_048_576;
const MAX_MAX_BYTES = 64 * 1_048_576;
const SFTP_CHUNK_BYTES = 64 * 1024;

/**
 * Wraps one authenticated ssh2 client. It owns all channel and SFTP work for a
 * single job, bounds every buffer, and settles each operation exactly once.
 */
export class SshExecutor implements RemoteExecutor {
  private readonly client: Client;
  private root = false;
  private closed = false;
  private lost = false;
  private readonly pending = new Set<(error: UpdaterError) => void>();

  constructor(client: Client) {
    this.client = client;
  }

  get isRoot(): boolean {
    return this.root;
  }

  setRoot(isRoot: boolean): void {
    this.root = isRoot;
  }

  exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    return this.run(command, undefined, options);
  }

  stream(command: string, sink: LogSink, options: ExecOptions = {}): Promise<ExecResult> {
    return this.run(command, sink, options);
  }

  readFile(remotePath: string, maxBytes?: number): Promise<string> {
    if (this.closed || this.lost) {
      return Promise.reject(closedError());
    }

    const limit = bounded(maxBytes, DEFAULT_MAX_BYTES, MAX_MAX_BYTES);

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let sftpClosed = false;
      let sftpSession: SFTPWrapper | undefined;
      let fileStream: Readable | undefined;
      const chunks: Buffer[] = [];
      let size = 0;

      const closeSftp = (): void => {
        if (sftpClosed) {
          return;
        }
        sftpClosed = true;
        try {
          sftpSession?.end();
        } catch {
          // The SFTP channel may already be closed.
        }
      };

      const settle = (error?: UpdaterError, value?: string): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.pending.delete(abort);
        try {
          fileStream?.destroy();
        } catch {
          // The stream may already be closed.
        }
        closeSftp();

        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve(value ?? "");
      };

      const abort = (error: UpdaterError): void => {
        settle(error);
      };

      this.pending.add(abort);

      try {
        this.client.sftp((error, sftp) => {
          if (settled) {
            try {
              sftp?.end();
            } catch {
              // The channel may already be gone.
            }
            return;
          }

          if (error !== undefined) {
            settle(failure("COMMAND_FAILED", `SFTP session failed: ${error.message}`, error));
            return;
          }

          sftpSession = sftp;

          try {
            fileStream = sftp.createReadStream(remotePath, { highWaterMark: SFTP_CHUNK_BYTES });
          } catch (streamError) {
            settle(
              failure(
                "COMMAND_FAILED",
                `SFTP open failed: ${errorMessage(streamError)}`,
                streamError,
              ),
            );
            return;
          }

          const stream = fileStream;

          stream.on("data", (chunk: Buffer) => {
            if (settled) {
              return;
            }
            if (size + chunk.length > limit) {
              settle(
                failure(
                  "COMMAND_FAILED",
                  `Remote file "${remotePath}" exceeds the ${limit} byte limit`,
                ),
              );
              return;
            }

            chunks.push(chunk);
            size += chunk.length;
          });

          stream.on("error", (streamError: Error) => {
            settle(
              failure(
                this.lost ? "SSH_CONNECT_FAILED" : "COMMAND_FAILED",
                `SFTP read failed: ${streamError.message}`,
                streamError,
              ),
            );
          });

          stream.on("end", () => {
            settle(undefined, Buffer.concat(chunks).toString("utf8"));
          });
        });
      } catch (error) {
        settle(
          failure(
            "SSH_CONNECT_FAILED",
            `SFTP session could not be started: ${errorMessage(error)}`,
            error,
          ),
        );
      }
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.failAll(new UpdaterError("SSH_CONNECT_FAILED", "SSH connection closed"));
    try {
      this.client.end();
    } catch {
      // The client may already be closed.
    }
  }

  /** Called by the connection layer when the socket ends or errors. */
  markConnectionLost(cause?: Error): void {
    if (this.lost) {
      return;
    }
    this.lost = true;
    this.failAll(
      failure(
        "SSH_CONNECT_FAILED",
        `SSH connection lost before the command completed${cause ? `: ${cause.message}` : ""}`,
        cause,
      ),
    );
  }

  private run(
    command: string,
    sink: LogSink | undefined,
    options: ExecOptions,
  ): Promise<ExecResult> {
    if (this.closed || this.lost) {
      return Promise.reject(closedError());
    }
    if (options.signal?.aborted === true) {
      return Promise.reject(new UpdaterError("SSH_CONNECT_FAILED", "SSH command aborted"));
    }

    const timeoutMs = bounded(options.timeoutMs, DEFAULT_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS);
    const maxBytes = bounded(options.maxBytes, DEFAULT_MAX_BYTES, MAX_MAX_BYTES);
    const signal = options.signal;

    safeSink(sink, (value) => value.command(command));

    return new Promise<ExecResult>((resolve, reject) => {
      let channel: ClientChannel | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined = undefined;
      let settled = false;
      let exitCode: number | undefined;
      let exitSignal: string | undefined;
      const stdout = new ByteAccumulator(maxBytes);
      const stderr = new ByteAccumulator(maxBytes);

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        this.pending.delete(abort);
        signal?.removeEventListener("abort", onAbort);
      };

      const settle = (error?: UpdaterError): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();

        if (error !== undefined) {
          reject(error);
          return;
        }

        resolve({
          stdout: stdout.toString(),
          stderr: stderr.toString(),
          code: exitCode ?? (exitSignal === undefined ? 0 : signalExitCode(exitSignal)),
          ...(stdout.truncated || stderr.truncated ? { truncated: true } : {}),
        });
      };

      const recordExit = (...args: unknown[]): void => {
        if (typeof args[0] === "number") {
          exitCode = args[0];
          return;
        }
        if (args[0] === null && typeof args[1] === "string") {
          exitSignal = args[1];
        }
      };

      const fail = (error: UpdaterError): void => {
        if (settled) {
          return;
        }
        try {
          channel?.close();
        } catch {
          // The channel may already be closing.
        }
        try {
          channel?.destroy();
        } catch {
          // The channel may already be destroyed.
        }
        settle(error);
      };

      const abort = (error: UpdaterError): void => {
        fail(error);
      };

      const onAbort = (): void => {
        fail(new UpdaterError("SSH_CONNECT_FAILED", "SSH command aborted"));
      };

      this.pending.add(abort);
      signal?.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        fail(new UpdaterError("COMMAND_TIMEOUT", `Command timed out after ${timeoutMs} ms`));
      }, timeoutMs);

      try {
        this.client.exec(`bash -lc ${shellQuote(command)}`, (error, stream) => {
          if (settled) {
            try {
              stream?.destroy();
            } catch {
              // The late channel is no longer needed.
            }
            return;
          }

          if (error !== undefined) {
            settle(
              failure(
                "COMMAND_FAILED",
                `SSH command could not be started: ${error.message}`,
                error,
              ),
            );
            return;
          }

          channel = stream;

          stream.on("data", (chunk: Buffer) => {
            if (settled) {
              return;
            }
            const text = stdout.append(chunk);
            if (text.length > 0) {
              safeSink(sink, (value) => value.stdout(text));
            }
          });

          stream.stderr.on("data", (chunk: Buffer) => {
            if (settled) {
              return;
            }
            const text = stderr.append(chunk);
            if (text.length > 0) {
              safeSink(sink, (value) => value.stderr(text));
            }
          });

          stream.on("exit", recordExit);

          stream.on("error", (streamError: Error) => {
            if (settled) {
              return;
            }
            fail(
              failure(
                this.lost ? "SSH_CONNECT_FAILED" : "COMMAND_FAILED",
                `SSH command failed: ${streamError.message}`,
                streamError,
              ),
            );
          });

          stream.on("close", (...args: unknown[]) => {
            recordExit(...args);

            setImmediate(() => {
              if (settled) {
                return;
              }
              if (this.closed || this.lost) {
                settle(
                  new UpdaterError(
                    "SSH_CONNECT_FAILED",
                    "SSH connection lost before the command completed",
                  ),
                );
                return;
              }
              settle();
            });
          });
        });
      } catch (error) {
        fail(synchronousCommandFailure(error));
      }
    });
  }

  private failAll(error: UpdaterError): void {
    const pending = [...this.pending];
    this.pending.clear();

    for (const abort of pending) {
      abort(error);
    }
  }
}

const SIGNAL_NUMBERS: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGBUS: 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGSEGV: 11,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
  SIGSTKFLT: 16,
  SIGCHLD: 17,
  SIGCONT: 18,
  SIGSTOP: 19,
  SIGTSTP: 20,
  SIGTTIN: 21,
  SIGTTOU: 22,
  SIGURG: 23,
  SIGXCPU: 24,
  SIGXFSZ: 25,
  SIGVTALRM: 26,
  SIGPROF: 27,
  SIGWINCH: 28,
  SIGIO: 29,
  SIGPWR: 30,
  SIGSYS: 31,
};

/**
 * shell-compatible representation of signal termination: 128 + signal number.
 * Unknown signal names use 255 so they can never be mistaken for success.
 */
function signalExitCode(signal: string): number {
  const number = SIGNAL_NUMBERS[signal.toUpperCase()];

  return 128 + (number ?? 127);
}

class ByteAccumulator {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  private dropped = false;

  constructor(private readonly limit: number) {}

  get truncated(): boolean {
    return this.dropped;
  }

  append(chunk: Buffer): string {
    const remaining = this.limit - this.size;

    if (remaining <= 0) {
      if (chunk.length > 0) {
        this.dropped = true;
      }
      return "";
    }

    if (chunk.length > remaining) {
      this.dropped = true;
    }

    const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
    this.chunks.push(slice);
    this.size += slice.length;

    return slice.toString("utf8");
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

function bounded(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(Math.max(Math.floor(value), 1), maximum);
}

function safeSink(sink: LogSink | undefined, write: (sink: LogSink) => void): void {
  if (sink === undefined) {
    return;
  }

  try {
    write(sink);
  } catch {
    // A broken log sink must not change command execution or settlement.
  }
}

function failure(code: ErrorCode, message: string, cause?: unknown): UpdaterError {
  return new UpdaterError(code, message, cause === undefined ? undefined : { cause });
}

function closedError(): UpdaterError {
  return new UpdaterError("SSH_CONNECT_FAILED", "SSH connection is closed");
}

function synchronousCommandFailure(error: unknown): UpdaterError {
  const message = errorMessage(error);
  const code: ErrorCode = message === "Not connected" ? "SSH_CONNECT_FAILED" : "COMMAND_FAILED";

  return failure(code, `SSH command could not be started: ${message}`, error);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

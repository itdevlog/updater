import type { Client, ClientChannel, SFTPWrapper } from "ssh2";

import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { UpdaterError } from "@/lib/errors";

import {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  type ExecOptions,
  type ExecResult,
  type LogSink,
  type RemoteExecutor,
} from "./types";

export interface RemoteExecutorOptions {
  isRoot?: boolean;
  /** Default abort signal applied to every command. */
  signal?: AbortSignal;
}

function commandFailed(message: string, cause?: unknown): UpdaterError {
  return new UpdaterError("COMMAND_FAILED", `COMMAND_FAILED: ${message}`, { cause });
}

function abortedError(signal: AbortSignal): UpdaterError {
  return new UpdaterError("COMMAND_FAILED", "COMMAND_FAILED: command aborted", {
    cause: signal.reason,
  });
}

function timedOutError(command: string, timeoutMs: number): UpdaterError {
  return new UpdaterError(
    "COMMAND_TIMEOUT",
    `COMMAND_TIMEOUT: command did not finish within ${timeoutMs} ms: ${command}`,
  );
}

interface Collector {
  /** Stores the accepted prefix of `chunk` and returns exactly that prefix. */
  push(chunk: Buffer): Buffer;
  text(): string;
}

function createCollector(maxBytes: number): Collector {
  const chunks: Buffer[] = [];
  let bytes = 0;

  return {
    push(chunk) {
      const remaining = maxBytes - bytes;
      if (remaining <= 0) {
        return Buffer.alloc(0);
      }
      const accepted = chunk.subarray(0, remaining);
      if (accepted.length > 0) {
        chunks.push(accepted);
        bytes += accepted.length;
      }
      return accepted;
    },
    text() {
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

function toBuffer(chunk: Buffer | string): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}

/** Log sinks must never break command execution. */
function forward(write: () => void): void {
  try {
    write();
  } catch {
    // Ignore sink failures; the command result is still returned.
  }
}

/**
 * Creates an executor over an already-authenticated `ssh2` client. The client
 * is owned by the executor: `close()` ends the SSH connection.
 */
export function createRemoteExecutor(
  client: Client,
  options: RemoteExecutorOptions = {},
): SshRemoteExecutor {
  return new SshRemoteExecutor(client, options);
}

export class SshRemoteExecutor implements RemoteExecutor {
  isRoot: boolean;
  readonly #client: Client;
  readonly #signal: AbortSignal | undefined;
  #closed = false;

  constructor(client: Client, options: RemoteExecutorOptions = {}) {
    this.#client = client;
    this.#signal = options.signal;
    this.isRoot = options.isRoot ?? false;
  }

  exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    return this.#run(command, options);
  }

  stream(command: string, sink: LogSink, options: ExecOptions = {}): Promise<ExecResult> {
    return this.#run(command, options, sink);
  }

  async readFile(
    remotePath: string,
    maxBytes = DEFAULT_MAX_OUTPUT_BYTES,
    options: ExecOptions = {},
  ): Promise<string> {
    const safePath = assertSafeAbsolutePath(remotePath, "path");
    const limit = Math.max(0, Math.trunc(maxBytes));
    const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    const signal = options.signal ?? this.#signal;

    if (this.#closed) {
      throw commandFailed("executor is closed");
    }
    if (signal?.aborted) {
      throw abortedError(signal);
    }

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let sftp: SFTPWrapper | undefined;
      let handle: Buffer | undefined;

      const onAbort = () => {
        fail(abortedError(signal as AbortSignal));
      };
      const onClientError = (error: Error) => {
        fail(commandFailed(`SSH connection failed: ${error.message}`, error));
      };
      const onClientClose = () => {
        fail(commandFailed("SSH connection closed"));
      };

      const cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        signal?.removeEventListener("abort", onAbort);
        this.#client.removeListener("error", onClientError);
        this.#client.removeListener("close", onClientClose);
      };

      const finish = (action: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (sftp !== undefined) {
          const session = sftp;
          if (handle !== undefined) {
            session.close(handle, () => session.end());
          } else {
            session.end();
          }
        }
        action();
      };

      const fail = (error: UpdaterError) => finish(() => reject(error));

      timer = setTimeout(() => {
        fail(
          new UpdaterError(
            "COMMAND_TIMEOUT",
            `COMMAND_TIMEOUT: reading "${safePath}" did not finish within ${timeoutMs} ms`,
          ),
        );
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#client.on("error", onClientError);
      this.#client.on("close", onClientClose);

      this.#client.sftp((sftpError, sftpStream) => {
        if (settled) {
          sftpStream?.end();
          return;
        }
        if (sftpError) {
          fail(commandFailed(`cannot open SFTP session: ${sftpError.message}`, sftpError));
          return;
        }

        sftp = sftpStream;

        sftpStream.on("error", (error: Error) => {
          fail(commandFailed(`SFTP session failed: ${error.message}`, error));
        });

        sftpStream.open(safePath, "r", (openError, openedHandle) => {
          if (settled) {
            return;
          }
          if (openError) {
            fail(commandFailed(`cannot open "${safePath}": ${openError.message}`, openError));
            return;
          }
          handle = openedHandle;

          sftpStream.fstat(openedHandle, (statError, stats) => {
            if (settled) {
              return;
            }
            if (statError) {
              fail(commandFailed(`cannot stat "${safePath}": ${statError.message}`, statError));
              return;
            }
            if (stats.size > limit) {
              fail(
                new UpdaterError(
                  "COMMAND_FAILED",
                  `COMMAND_FAILED: file "${safePath}" is ${stats.size} bytes, exceeding the ${limit} byte limit`,
                ),
              );
              return;
            }

            const chunks: Buffer[] = [];
            let position = 0;

            const readNext = () => {
              if (settled) {
                return;
              }
              const remaining = stats.size - position;
              if (remaining <= 0) {
                finish(() => resolve(Buffer.concat(chunks).toString("utf8")));
                return;
              }

              const length = Math.min(64 * 1024, remaining);
              const buffer = Buffer.alloc(length);
              sftpStream.read(openedHandle, buffer, 0, length, position, (readError, bytesRead) => {
                if (settled) {
                  return;
                }
                if (readError) {
                  fail(commandFailed(`cannot read "${safePath}": ${readError.message}`, readError));
                  return;
                }
                if (bytesRead <= 0) {
                  finish(() => resolve(Buffer.concat(chunks).toString("utf8")));
                  return;
                }
                chunks.push(buffer.subarray(0, bytesRead));
                position += bytesRead;
                readNext();
              });
            };

            readNext();
          });
        });
      });
    });
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#client.end();
  }

  #run(command: string, options: ExecOptions, sink?: LogSink): Promise<ExecResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const signal = options.signal ?? this.#signal;
    const wrapped = `bash -lc ${shellQuote(command)}`;

    return new Promise<ExecResult>((resolve, reject) => {
      if (this.#closed) {
        reject(commandFailed("executor is closed"));
        return;
      }
      if (signal?.aborted) {
        reject(abortedError(signal));
        return;
      }

      const stdout = createCollector(maxBytes);
      const stderr = createCollector(maxBytes);
      let channel: ClientChannel | undefined;
      let exitCode: number | null | undefined = null;
      let exitSignal: string | null = null;
      let timer: NodeJS.Timeout | undefined;
      let settled = false;

      const onAbort = () => {
        fail(abortedError(signal as AbortSignal));
      };
      const onClientError = (error: Error) => {
        fail(commandFailed(`SSH connection failed: ${error.message}`, error));
      };
      const onClientClose = () => {
        fail(commandFailed("SSH connection closed"));
      };

      const cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        signal?.removeEventListener("abort", onAbort);
        this.#client.removeListener("error", onClientError);
        this.#client.removeListener("close", onClientClose);
      };

      const settle = (action: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        action();
      };

      const fail = (error: UpdaterError) => {
        settle(() => {
          channel?.close();
          reject(error);
        });
      };

      timer = setTimeout(() => {
        fail(timedOutError(command, timeoutMs));
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#client.on("error", onClientError);
      this.#client.on("close", onClientClose);

      if (sink) {
        forward(() => sink.command(command));
      }

      try {
        this.#client.exec(wrapped, (execError, stream) => {
          if (settled) {
            stream?.close();
            return;
          }
          if (execError) {
            fail(commandFailed(`cannot execute command: ${execError.message}`, execError));
            return;
          }

          channel = stream;

          stream.on("data", (chunk: Buffer | string) => {
            const accepted = stdout.push(toBuffer(chunk));
            if (accepted.length > 0 && sink) {
              forward(() => sink.stdout(accepted.toString("utf8")));
            }
          });
          stream.stderr.on("data", (chunk: Buffer | string) => {
            const accepted = stderr.push(toBuffer(chunk));
            if (accepted.length > 0 && sink) {
              forward(() => sink.stderr(accepted.toString("utf8")));
            }
          });
          stream.on("exit", (code: number | null | undefined, signal?: string) => {
            exitCode = code;
            if (signal) {
              exitSignal = signal;
            }
          });
          stream.on("error", (error: Error) => {
            fail(commandFailed(`command channel failed: ${error.message}`, error));
          });
          stream.stderr.on("error", (error: Error) => {
            fail(commandFailed(`command stderr failed: ${error.message}`, error));
          });
          stream.on("close", () => {
            if ((exitCode === null || exitCode === undefined) && exitSignal !== null) {
              settle(() => reject(commandFailed(`command terminated by signal ${exitSignal}`)));
              return;
            }
            settle(() =>
              resolve({
                stdout: stdout.text(),
                stderr: stderr.text(),
                code: exitCode ?? 0,
              }),
            );
          });
        });
      } catch (error) {
        fail(
          commandFailed(
            `cannot start command: ${error instanceof Error ? error.message : String(error)}`,
            error,
          ),
        );
      }
    });
  }
}

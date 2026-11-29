import type {
  ExecContext,
  ExecOptions,
  ExecResult,
  LogSink,
  RemoteExecutor,
} from "@/lib/ssh/types";

import { FakeLogSink } from "./fake-log";

export interface FakeResponse {
  stdout?: string;
  stderr?: string;
  code?: number;
}

export type FakeMatcher = string | RegExp;

export type FakeCommandSpec =
  [matcher: FakeMatcher, response: FakeResponse] | { match: FakeMatcher; result: FakeResponse };

export interface FakeExecutorOptions {
  isRoot?: boolean;
  /** Response used when no configured command matches. Defaults to exit 0. */
  defaultResult?: FakeResponse;
  /** Files returned by `readFile`; unknown paths reject. */
  files?: Record<string, string>;
}

function matches(matcher: FakeMatcher, command: string): boolean {
  return typeof matcher === "string" ? command.includes(matcher) : matcher.test(command);
}

function normalize(spec: FakeCommandSpec): { match: FakeMatcher; result: FakeResponse } {
  return Array.isArray(spec) ? { match: spec[0], result: spec[1] } : spec;
}

/**
 * Scriptable `RemoteExecutor`. Commands are matched in declaration order by
 * substring (string matcher) or regex; every invocation is recorded with its
 * full command and options.
 */
export class FakeExecutor implements RemoteExecutor {
  readonly commands: string[] = [];
  readonly calls: Array<{ command: string; options?: ExecOptions }> = [];
  readonly reads: string[] = [];
  isRoot: boolean;

  private readonly specs: Array<{ match: FakeMatcher; result: FakeResponse }>;
  private readonly defaultResult: FakeResponse;
  private readonly files: Record<string, string>;

  constructor(specs: FakeCommandSpec[] = [], options: FakeExecutorOptions = {}) {
    this.specs = specs.map(normalize);
    this.defaultResult = options.defaultResult ?? {};
    this.files = options.files ?? {};
    this.isRoot = options.isRoot ?? false;
  }

  private responseFor(command: string): Required<FakeResponse> {
    const spec = this.specs.find((candidate) => matches(candidate.match, command));
    const result = spec?.result ?? this.defaultResult;
    return {
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      code: result.code ?? 0,
    };
  }

  exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    if (options?.signal?.aborted) {
      return Promise.reject(options.signal.reason ?? new Error("aborted"));
    }

    this.commands.push(command);
    this.calls.push({ command, options });
    return Promise.resolve(this.responseFor(command));
  }

  async stream(command: string, sink: LogSink, options?: ExecOptions): Promise<ExecResult> {
    sink.command(command);
    const result = await this.exec(command, options);
    if (result.stdout !== "") {
      sink.stdout(result.stdout);
    }
    if (result.stderr !== "") {
      sink.stderr(result.stderr);
    }
    return result;
  }

  readFile(path: string, maxBytes?: number, options?: ExecOptions): Promise<string> {
    void options;
    this.reads.push(path);
    if (!Object.hasOwn(this.files, path)) {
      return Promise.reject(new Error(`unexpected read of ${path}`));
    }
    return Promise.resolve(this.files[path] ?? "");
  }

  close(): void {
    // Nothing to release in the fake.
  }
}

export interface FakeContextOptions extends FakeExecutorOptions {
  commands?: FakeCommandSpec[];
  arch?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  log?: LogSink;
  executor?: FakeExecutor;
}

export type FakeContext = ExecContext & {
  executor: FakeExecutor;
  /** Full command strings recorded by the executor, shared by reference. */
  commands: string[];
};

/** Builds an `ExecContext` backed by `FakeExecutor` for updater tests. */
export function fakeCtx(options: FakeContextOptions = {}): FakeContext {
  const executor =
    options.executor ??
    new FakeExecutor(options.commands ?? [], {
      isRoot: options.isRoot,
      defaultResult: options.defaultResult,
      files: options.files,
    });

  return {
    executor,
    isRoot: options.isRoot ?? executor.isRoot,
    arch: options.arch ?? "x86_64",
    log: options.log ?? new FakeLogSink(),
    timeoutMs: options.timeoutMs ?? 300_000,
    signal: options.signal ?? new AbortController().signal,
    commands: executor.commands,
  };
}

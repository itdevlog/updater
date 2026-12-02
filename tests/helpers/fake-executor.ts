import type {
  ExecContext,
  ExecOptions,
  ExecResult,
  LogSink,
  RemoteExecutor,
} from "@/lib/ssh/types";
import { FakeLogSink } from "./fake-log";

export type FakeResultFactory = (
  command: string,
  opts?: ExecOptions,
) => Partial<ExecResult> | Promise<Partial<ExecResult>>;

export interface FakeCommandRuleObject {
  /** Regex or substring matched against the complete remote command. */
  match: RegExp | string;
  /** Result returned for a matching command. */
  result: Partial<ExecResult> | FakeResultFactory;
}

/** Accepts either an object rule or the terse `[match, result]` tuple form. */
export type FakeCommandRule =
  FakeCommandRuleObject | readonly [RegExp | string, Partial<ExecResult> | FakeResultFactory];

export interface FakeExecutorOptions {
  commands?: FakeCommandRule[];
  defaultResult?: Partial<ExecResult>;
  files?: Record<string, string>;
  isRoot?: boolean;
}

export const DEFAULT_FAKE_RESULT: ExecResult = { stdout: "", stderr: "", code: 0 };

export class FakeExecutor implements RemoteExecutor {
  readonly commands: string[] = [];
  readonly streamedCommands: string[] = [];
  readonly readFiles: string[] = [];
  readonly isRoot: boolean;
  closed = false;

  constructor(private readonly options: FakeExecutorOptions = {}) {
    this.isRoot = options.isRoot ?? false;
  }

  async exec(command: string, opts?: ExecOptions): Promise<ExecResult> {
    this.commands.push(command);
    return this.resolve(command, opts);
  }

  async stream(command: string, sink: LogSink, opts?: ExecOptions): Promise<ExecResult> {
    this.streamedCommands.push(command);
    sink.command(command);
    const result = await this.exec(command, opts);

    if (result.stdout.length > 0) {
      sink.stdout(result.stdout);
    }
    if (result.stderr.length > 0) {
      sink.stderr(result.stderr);
    }

    return result;
  }

  async readFile(path: string): Promise<string> {
    this.readFiles.push(path);
    const content = this.options.files?.[path];

    if (content === undefined) {
      throw new Error(`ENOENT: ${path}`);
    }

    return content;
  }

  close(): void {
    this.closed = true;
  }

  private async resolve(command: string, opts?: ExecOptions): Promise<ExecResult> {
    const rule = this.options.commands?.find((candidate) => matches(ruleMatch(candidate), command));
    if (rule === undefined) {
      return { ...DEFAULT_FAKE_RESULT, ...this.options.defaultResult };
    }

    const result = ruleResult(rule);
    const value = typeof result === "function" ? await result(command, opts) : result;

    return {
      ...DEFAULT_FAKE_RESULT,
      ...value,
      stdout: value.stdout ?? "",
      stderr: value.stderr ?? "",
      code: value.code ?? 0,
    };
  }
}

export interface FakeExecContext extends ExecContext {
  /** Convenience alias for `executor.commands`. */
  commands: string[];
  executor: FakeExecutor;
  log: FakeLogSink;
}

export interface FakeContextOptions extends FakeExecutorOptions {
  arch?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  log?: FakeLogSink;
}

export function fakeCtx(options: FakeContextOptions = {}): FakeExecContext {
  const executor = new FakeExecutor(options);
  const log = options.log ?? new FakeLogSink();

  return {
    executor,
    commands: executor.commands,
    isRoot: options.isRoot ?? false,
    arch: options.arch ?? "amd64",
    log,
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal ?? new AbortController().signal,
  };
}

function isTupleRule(
  rule: FakeCommandRule,
): rule is readonly [RegExp | string, Partial<ExecResult> | FakeResultFactory] {
  return Array.isArray(rule);
}

function ruleMatch(rule: FakeCommandRule): RegExp | string {
  return isTupleRule(rule) ? rule[0] : rule.match;
}

function ruleResult(rule: FakeCommandRule): Partial<ExecResult> | FakeResultFactory {
  return isTupleRule(rule) ? rule[1] : rule.result;
}

function matches(pattern: RegExp | string, command: string): boolean {
  if (typeof pattern === "string") {
    return command.includes(pattern);
  }

  pattern.lastIndex = 0;
  return pattern.test(command);
}

import type { LogSink } from "@/lib/ssh/types";

export type LogEntryType = "info" | "stdout" | "stderr" | "command";

export interface LogEntry {
  type: LogEntryType;
  message: string;
}

/**
 * In-memory `LogSink` used by updater tests. Every call is retained in order so
 * tests can assert both the streamed output and the commands that were logged.
 */
export class FakeLogSink implements LogSink {
  readonly entries: LogEntry[] = [];

  info(message: string): void {
    this.entries.push({ type: "info", message });
  }

  stdout(chunk: string): void {
    this.entries.push({ type: "stdout", message: chunk });
  }

  stderr(chunk: string): void {
    this.entries.push({ type: "stderr", message: chunk });
  }

  command(command: string): void {
    this.entries.push({ type: "command", message: command });
  }

  /** Commands recorded through `command()`, in order. */
  get commands(): string[] {
    return this.entries.filter((entry) => entry.type === "command").map((entry) => entry.message);
  }

  /** All recorded text concatenated, useful for loose assertions. */
  get text(): string {
    return this.entries.map((entry) => entry.message).join("");
  }
}

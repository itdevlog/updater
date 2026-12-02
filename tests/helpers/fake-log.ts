import type { LogSink } from "@/lib/ssh/types";

/** In-memory log sink used by updater strategy tests. */
export class FakeLogSink implements LogSink {
  readonly infoMessages: string[] = [];
  readonly stdoutChunks: string[] = [];
  readonly stderrChunks: string[] = [];
  readonly commands: string[] = [];

  info(message: string): void {
    this.infoMessages.push(message);
  }

  stdout(chunk: string): void {
    this.stdoutChunks.push(chunk);
  }

  stderr(chunk: string): void {
    this.stderrChunks.push(chunk);
  }

  command(command: string): void {
    this.commands.push(command);
  }

  reset(): void {
    this.infoMessages.length = 0;
    this.stdoutChunks.length = 0;
    this.stderrChunks.length = 0;
    this.commands.length = 0;
  }
}

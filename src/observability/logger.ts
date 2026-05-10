import type { AgentLoopEvent, AgentLoopLogLevel } from "./events.js";
import { isLevelEnabled } from "./events.js";

export type AgentLoopEventSink = {
  emit(event: AgentLoopEvent): Promise<void> | void;
  flush?: () => Promise<void>;
};

export type AgentLoopSinkRegistration = {
  sink: AgentLoopEventSink;
  level: AgentLoopLogLevel;
};

export class AgentLoopLogger {
  private reportedSinkError = false;

  constructor(private readonly sinks: AgentLoopSinkRegistration[]) {}

  async emit(event: AgentLoopEvent): Promise<void> {
    const writes = this.sinks
      .filter((entry) => isLevelEnabled(event.level, entry.level))
      .map(async (entry) => {
        try {
          await entry.sink.emit(event);
        } catch (error) {
          this.reportSinkError(error);
        }
      });

    await Promise.all(writes);
  }

  async flush(): Promise<void> {
    const flushes = this.sinks.map(async (entry) => {
      try {
        await entry.sink.flush?.();
      } catch (error) {
        this.reportSinkError(error);
      }
    });
    await Promise.all(flushes);
  }

  private reportSinkError(error: unknown): void {
    if (this.reportedSinkError) {
      return;
    }
    this.reportedSinkError = true;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`agent-loop: failed to write progress log: ${message}\n`);
  }
}

export const noopEventSink: AgentLoopEventSink = {
  emit: () => undefined
};

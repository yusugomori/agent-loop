import type { AgentLoopEvent } from "../observability/events.js";
import type { RunListEntry, RunSnapshot } from "../runs/RunStore.js";

export type Disposable = {
  dispose(): void | Promise<void>;
};

export type RunEventCursor = {
  nextLine: number;
  byteOffset: number;
};

export type ObservedRunEvent = {
  index: number;
  cursor: RunEventCursor;
  event: AgentLoopEvent | unknown;
  raw: string;
};

export type RunRootChange =
  | { type: "run.added"; run: RunListEntry }
  | { type: "run.changed"; run: RunListEntry }
  | { type: "run.removed"; runId: string; runDir: string }
  | { type: "run.root.rescanned"; runs: RunListEntry[] };

export type RunChange =
  | { type: "snapshot"; snapshot: RunSnapshot }
  | { type: "event"; event: ObservedRunEvent }
  | { type: "error"; error: string };

export type RunObserver = {
  listRuns(input: { repo: string; configPath?: string }): Promise<RunListEntry[]>;
  readRun(input: { runDir: string }): Promise<RunSnapshot>;
  readEvents(input: {
    runDir: string;
    after?: RunEventCursor;
    limit?: number;
  }): Promise<ObservedRunEvent[]>;
  observeRunRoot(
    input: { repo: string; configPath?: string },
    onChange: (change: RunRootChange) => void
  ): Promise<Disposable>;
  observeRun(
    input: { runDir: string; after?: RunEventCursor },
    onChange: (change: RunChange) => void
  ): Promise<Disposable>;
};

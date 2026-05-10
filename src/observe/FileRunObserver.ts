import { type FSWatcher, watch } from "node:fs";
import { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { RunListEntry, RunSnapshot } from "../runs/RunStore.js";
import { listRuns as listRunsInRoot, readRunSnapshot, resolveRunRoot } from "../runs/RunStore.js";
import { readRunEventLog } from "./eventLog.js";
import { DebouncedScheduler } from "./scheduler.js";
import type {
  Disposable,
  ObservedRunEvent,
  RunChange,
  RunEventCursor,
  RunObserver,
  RunRootChange
} from "./types.js";

export type FileRunObserverOptions = {
  useFsWatch?: boolean;
  debounceMs?: number;
  runRootPollMs?: number;
  selectedRunPollMs?: number;
};

const DEFAULT_RUN_ROOT_POLL_MS = 5_000;
const DEFAULT_SELECTED_RUN_POLL_MS = 1_000;
const DEFAULT_DEBOUNCE_MS = 50;
const RUN_FILES = new Set(["state.json", "events.jsonl", "summary.md", "final.patch"]);

export class FileRunObserver implements RunObserver {
  private readonly useFsWatch: boolean;
  private readonly debounceMs: number;
  private readonly runRootPollMs: number;
  private readonly selectedRunPollMs: number;

  constructor(options: FileRunObserverOptions = {}) {
    this.useFsWatch = options.useFsWatch ?? true;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.runRootPollMs = options.runRootPollMs ?? DEFAULT_RUN_ROOT_POLL_MS;
    this.selectedRunPollMs = options.selectedRunPollMs ?? DEFAULT_SELECTED_RUN_POLL_MS;
  }

  async listRuns(input: { repo: string; configPath?: string }): Promise<RunListEntry[]> {
    const runRoot = await resolveRunRoot(input.repo, input.configPath);
    return listRunsInRoot(runRoot);
  }

  async readRun(input: { runDir: string }): Promise<RunSnapshot> {
    return readRunSnapshot(input.runDir);
  }

  async readEvents(input: {
    runDir: string;
    after?: RunEventCursor;
    limit?: number;
  }): Promise<ObservedRunEvent[]> {
    const result = await readRunEventLog(input.runDir, {
      after: input.after,
      limit: input.limit
    });
    return result.events;
  }

  async observeRunRoot(
    input: { repo: string; configPath?: string },
    onChange: (change: RunRootChange) => void
  ): Promise<Disposable> {
    const runRoot = await resolveRunRoot(input.repo, input.configPath);
    let disposed = false;
    let watcher: FSWatcher | null = null;
    let scheduler: DebouncedScheduler | null = null;
    let previous = new Map<string, RunListEntry>();
    let initialized = false;

    const ensureWatcher = () => {
      if (!this.useFsWatch || watcher || disposed) {
        return;
      }
      watcher = this.watchDirectory(runRoot, () => scheduler?.request());
    };

    const reconcile = async () => {
      if (disposed) {
        return;
      }

      ensureWatcher();
      const runs = await listRunsInRoot(runRoot);
      if (disposed) {
        return;
      }

      const next = new Map(runs.map((run) => [run.runId, run]));
      if (!initialized) {
        initialized = true;
        previous = next;
        onChange({ type: "run.root.rescanned", runs });
        return;
      }

      for (const [runId, run] of previous) {
        if (!next.has(runId)) {
          onChange({ type: "run.removed", runId, runDir: run.runDir });
        }
      }

      for (const [runId, run] of next) {
        const oldRun = previous.get(runId);
        if (!oldRun) {
          onChange({ type: "run.added", run });
        } else if (oldRun.runDir !== run.runDir || oldRun.mtimeMs !== run.mtimeMs) {
          onChange({ type: "run.changed", run });
        }
      }

      previous = next;
    };

    scheduler = new DebouncedScheduler(reconcile, {
      debounceMs: this.debounceMs,
      intervalMs: this.runRootPollMs,
      runImmediately: true
    });
    scheduler.start();

    return {
      dispose: () => {
        disposed = true;
        scheduler?.dispose();
        watcher?.close();
      }
    };
  }

  async observeRun(
    input: { runDir: string; after?: RunEventCursor },
    onChange: (change: RunChange) => void
  ): Promise<Disposable> {
    let disposed = false;
    let cursor = input.after;
    let snapshotFingerprint: string | null = null;
    let runWatcher: FSWatcher | null = null;
    let artifactsWatcher: FSWatcher | null = null;
    let scheduler: DebouncedScheduler | null = null;
    const store = ArtifactStore.open(input.runDir);

    const emit = (change: RunChange) => {
      if (!disposed) {
        onChange(change);
      }
    };

    const ensureWatchers = () => {
      if (!this.useFsWatch || disposed) {
        return;
      }

      runWatcher ??= this.watchDirectory(input.runDir, (filename) => {
        if (!filename || RUN_FILES.has(filename) || filename === "artifacts") {
          scheduler?.request();
        }
      });
      artifactsWatcher ??= this.watchDirectory(store.paths.artifactsDir, () =>
        scheduler?.request()
      );
    };

    const reconcile = async () => {
      if (disposed) {
        return;
      }

      ensureWatchers();

      try {
        const snapshot = await readRunSnapshot(input.runDir);
        const nextFingerprint = fingerprintSnapshot(snapshot);
        if (snapshotFingerprint !== nextFingerprint) {
          snapshotFingerprint = nextFingerprint;
          emit({ type: "snapshot", snapshot });
        }
      } catch (error) {
        emit({ type: "error", error: formatError(error) });
      }

      try {
        const result = await readRunEventLog(input.runDir, { after: cursor });
        cursor = result.cursor;

        for (const warning of result.warnings) {
          emit({ type: "error", error: warning.message });
        }
        for (const event of result.events) {
          emit({ type: "event", event });
        }
      } catch (error) {
        emit({ type: "error", error: formatError(error) });
      }
    };

    scheduler = new DebouncedScheduler(reconcile, {
      debounceMs: this.debounceMs,
      intervalMs: this.selectedRunPollMs,
      runImmediately: true
    });
    scheduler.start();

    return {
      dispose: () => {
        disposed = true;
        scheduler?.dispose();
        runWatcher?.close();
        artifactsWatcher?.close();
      }
    };
  }

  private watchDirectory(
    directory: string,
    onChange: (filename: string | null) => void
  ): FSWatcher | null {
    try {
      return watch(directory, { persistent: false }, (_eventType, filename) => {
        onChange(filename ? filename.toString() : null);
      });
    } catch {
      return null;
    }
  }
}

function fingerprintSnapshot(snapshot: RunSnapshot): string {
  return JSON.stringify({
    state: snapshot.state,
    input: snapshot.input,
    artifactFiles: snapshot.artifactFiles,
    finalPatchExists: snapshot.finalPatchExists,
    summaryExists: snapshot.summaryExists
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

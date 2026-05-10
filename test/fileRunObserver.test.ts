import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import type { AgentLoopEvent } from "../src/observability/events.js";
import { FileRunObserver } from "../src/observe/FileRunObserver.js";
import type { RunChange, RunRootChange } from "../src/observe/types.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

describe("FileRunObserver", () => {
  it("discovers run-root additions through polling when filesystem watching is disabled", async () => {
    const repo = await createRepo();
    const observer = new FileRunObserver({
      useFsWatch: false,
      debounceMs: 1,
      runRootPollMs: 20
    });
    const changes: RunRootChange[] = [];

    const subscription = await observer.observeRunRoot({ repo }, (change) => changes.push(change));
    try {
      await waitFor(() => changes.find((change) => change.type === "run.root.rescanned"));

      await createRun(repo, "20260509-120000-discovered");

      const added = await waitFor(() =>
        changes.find(
          (change) =>
            change.type === "run.added" && change.run.runId === "20260509-120000-discovered"
        )
      );
      expect(added).toMatchObject({
        type: "run.added",
        run: {
          runId: "20260509-120000-discovered"
        }
      });
    } finally {
      await subscription.dispose();
    }
  });

  it("tails selected run events", async () => {
    const repo = await createRepo();
    const store = await createRun(repo, "20260509-120010-events");
    const observer = new FileRunObserver({
      useFsWatch: false,
      debounceMs: 1,
      selectedRunPollMs: 20
    });
    const changes: RunChange[] = [];

    const subscription = await observer.observeRun({ runDir: store.paths.runDir }, (change) =>
      changes.push(change)
    );
    try {
      await store.appendEvent(event("phase.started", "Phase started", store.paths.runDir));

      const observed = await waitFor(() =>
        changes.find(
          (change) =>
            change.type === "event" &&
            typeof change.event.event === "object" &&
            change.event.event !== null &&
            "type" in change.event.event &&
            change.event.event.type === "phase.started"
        )
      );
      expect(observed).toMatchObject({
        type: "event",
        event: {
          index: 1
        }
      });
    } finally {
      await subscription.dispose();
    }
  });

  it("refreshes selected run snapshots after state changes", async () => {
    const repo = await createRepo();
    const store = await createRun(repo, "20260509-120020-snapshot", "new");
    const observer = new FileRunObserver({
      useFsWatch: false,
      debounceMs: 1,
      selectedRunPollMs: 20
    });
    const snapshots: Array<Extract<RunChange, { type: "snapshot" }>["snapshot"]> = [];

    const subscription = await observer.observeRun({ runDir: store.paths.runDir }, (change) => {
      if (change.type === "snapshot") {
        snapshots.push(change.snapshot);
      }
    });
    try {
      await waitFor(() => snapshots.find((snapshot) => snapshot.state?.status === "new"));

      await store.writeState({
        run_id: "20260509-120020-snapshot",
        status: "done",
        attempt: 1,
        plan_attempt: 0
      });

      const updated = await waitFor(() =>
        snapshots.find((snapshot) => snapshot.state?.status === "done")
      );
      expect(updated.state).toMatchObject({
        run_id: "20260509-120020-snapshot",
        status: "done"
      });
    } finally {
      await subscription.dispose();
    }
  });

  it("stops root observation callbacks after disposal", async () => {
    const repo = await createRepo();
    const observer = new FileRunObserver({
      useFsWatch: false,
      debounceMs: 1,
      runRootPollMs: 10
    });
    const changes: RunRootChange[] = [];

    const subscription = await observer.observeRunRoot({ repo }, (change) => changes.push(change));
    await waitFor(() => changes.find((change) => change.type === "run.root.rescanned"));
    await subscription.dispose();

    await createRun(repo, "20260509-120030-after-dispose");
    await delay(80);

    expect(
      changes.some(
        (change) =>
          change.type === "run.added" && change.run.runId === "20260509-120030-after-dispose"
      )
    ).toBe(false);
  });

  it("uses polling fallback for selected run changes when filesystem watching is disabled", async () => {
    const repo = await createRepo();
    const store = await createRun(repo, "20260509-120040-polling", "new");
    const observer = new FileRunObserver({
      useFsWatch: false,
      debounceMs: 1,
      selectedRunPollMs: 20
    });
    const changes: RunChange[] = [];

    const subscription = await observer.observeRun({ runDir: store.paths.runDir }, (change) =>
      changes.push(change)
    );
    try {
      await waitFor(() =>
        changes.find(
          (change) => change.type === "snapshot" && change.snapshot.state?.status === "new"
        )
      );

      await store.appendEvent(event("agent.activity", "Working", store.paths.runDir));
      await store.writeState({
        run_id: "20260509-120040-polling",
        status: "summary_running",
        attempt: 1,
        plan_attempt: 0
      });

      await waitFor(() =>
        changes.find(
          (change) =>
            change.type === "snapshot" && change.snapshot.state?.status === "summary_running"
        )
      );
      await waitFor(() =>
        changes.find(
          (change) =>
            change.type === "event" &&
            typeof change.event.event === "object" &&
            change.event.event !== null &&
            "type" in change.event.event &&
            change.event.event.type === "agent.activity"
        )
      );
    } finally {
      await subscription.dispose();
    }
  });
});

async function createRepo(): Promise<string> {
  const repo = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-observer-")));
  await mkdir(path.join(repo, ".agent-loop"), { recursive: true });
  return repo;
}

async function createRun(
  repo: string,
  runId: string,
  status = "prepare_run"
): Promise<ArtifactStore> {
  const store = await ArtifactStore.create({
    runRoot: path.join(repo, ".agent-loop", "runs"),
    runId
  });
  await store.writeInput("Observer test\n");
  await store.writeState({
    run_id: runId,
    status,
    attempt: 0,
    plan_attempt: 0
  });
  return store;
}

function event(type: AgentLoopEvent["type"], message: string, runDir: string): AgentLoopEvent {
  return {
    timestamp: "2026-05-09T00:00:00.000Z",
    level: "info",
    type,
    run_id: path.basename(runDir),
    message
  };
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 1_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    await delay(10);
  }
  throw new Error("Timed out waiting for FileRunObserver test condition");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

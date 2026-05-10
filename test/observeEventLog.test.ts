import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import type { AgentLoopEvent } from "../src/observability/events.js";
import { readRunEventLog } from "../src/observe/eventLog.js";

describe("readRunEventLog", () => {
  it("reads valid JSONL events and returns cursors", async () => {
    const store = await createStore("valid-jsonl");
    await store.appendEvent(event("run.started", "Run started"));
    await store.appendEvent(event("phase.started", "Phase started"));

    const result = await readRunEventLog(store.paths.runDir);

    expect(result.truncated).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.events).toHaveLength(2);
    expect(result.events.map((item) => item.index)).toEqual([1, 2]);
    expect(result.events[0]?.event).toMatchObject({ type: "run.started" });
    expect(result.events[1]?.event).toMatchObject({ type: "phase.started" });
    expect(result.cursor).toEqual(result.events[1]?.cursor);
    expect(result.cursor.byteOffset).toBeGreaterThan(0);
  });

  it("keeps malformed JSONL lines as raw events", async () => {
    const store = await createStore("malformed-lines");
    await writeFile(
      store.paths.eventsFile,
      `${JSON.stringify(event("run.started", "Run started"))}\nnot-json\n`,
      "utf8"
    );

    const result = await readRunEventLog(store.paths.runDir);

    expect(result.events).toHaveLength(2);
    expect(result.events[0]?.event).toMatchObject({ type: "run.started" });
    expect(result.events[1]).toMatchObject({
      index: 2,
      event: "not-json",
      raw: "not-json"
    });
  });

  it("resumes from a cursor", async () => {
    const store = await createStore("cursor-resume");
    await store.appendEvent(event("run.started", "Run started"));
    await store.appendEvent(event("phase.started", "Phase started"));

    const first = await readRunEventLog(store.paths.runDir, { limit: 1 });
    const second = await readRunEventLog(store.paths.runDir, { after: first.cursor });

    expect(first.events).toHaveLength(1);
    expect(first.events[0]?.event).toMatchObject({ type: "run.started" });
    expect(second.events).toHaveLength(1);
    expect(second.events[0]?.event).toMatchObject({ type: "phase.started" });
    expect(second.events[0]?.index).toBe(2);
  });

  it("handles empty event files", async () => {
    const store = await createStore("empty-file");
    await writeFile(store.paths.eventsFile, "", "utf8");

    const result = await readRunEventLog(store.paths.runDir);

    expect(result.events).toEqual([]);
    expect(result.cursor).toEqual({ nextLine: 0, byteOffset: 0 });
    expect(result.truncated).toBe(false);
  });

  it("handles missing event files", async () => {
    const store = await createStore("missing-file");

    const result = await readRunEventLog(store.paths.runDir);

    expect(result.events).toEqual([]);
    expect(result.cursor).toEqual({ nextLine: 0, byteOffset: 0 });
    expect(result.truncated).toBe(false);
  });

  it("recovers from truncation by restarting at the beginning", async () => {
    const store = await createStore("truncation-recovery");
    await store.appendEvent(event("run.started", "Run started"));
    await store.appendEvent(event("phase.started", "Phase started"));
    const beforeTruncation = await readRunEventLog(store.paths.runDir);

    await writeFile(
      store.paths.eventsFile,
      `${JSON.stringify(event("run.failed", "Failed"))}\n`,
      "utf8"
    );
    const recovered = await readRunEventLog(store.paths.runDir, {
      after: beforeTruncation.cursor
    });

    expect(recovered.truncated).toBe(true);
    expect(recovered.warnings).toHaveLength(1);
    expect(recovered.events).toHaveLength(1);
    expect(recovered.events[0]?.index).toBe(1);
    expect(recovered.events[0]?.event).toMatchObject({ type: "run.failed" });
  });
});

async function createStore(label: string): Promise<ArtifactStore> {
  const root = await mkdtemp(path.join(os.tmpdir(), `agent-loop-observe-${label}-`));
  return ArtifactStore.create({
    runRoot: path.join(root, "runs"),
    runId: "20260509-120000-test"
  });
}

function event(type: AgentLoopEvent["type"], message: string): AgentLoopEvent {
  return {
    timestamp: "2026-05-09T00:00:00.000Z",
    level: "info",
    type,
    run_id: "20260509-120000-test",
    message
  };
}

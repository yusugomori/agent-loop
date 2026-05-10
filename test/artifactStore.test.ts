import { mkdtemp, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

describe("ArtifactStore", () => {
  it("creates and writes the documented run layout", async () => {
    const runRoot = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-runs-")));
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-153000-login-error"
    });

    await store.writeInput("# Fix login error\n");
    await store.writeState({ status: "PREPARE_RUN" });
    await store.updateState<{ status: string; phase: string }>({ phase: "requirements" });
    await store.appendEvent({ type: "run_started" });
    await store.appendEvent({ type: "phase_started", phase: "requirements" });
    await store.appendProtocolEvent({ method: "turn/start" });
    await store.writeJsonArtifact("requirements", { title: "Fix login error" });
    await store.writePlanMarkdown("# Plan\n");
    await store.writeTextArtifact("plan-revision.md", "# Revised Plan\n");
    await store.writeFinalPatch("diff --git a/file b/file\n");
    await store.writeSummary("Done\n");

    expect(await readdir(store.paths.runDir)).toEqual(
      expect.arrayContaining([
        "artifacts",
        "events.jsonl",
        "protocol-events.jsonl",
        "final.patch",
        "input.md",
        "state.json",
        "summary.md"
      ])
    );
    expect(await readdir(store.paths.artifactsDir)).toEqual(
      expect.arrayContaining(["plan-revision.md", "plan.md", "requirements.json"])
    );
    expect(await readFile(store.paths.inputFile, "utf8")).toBe("# Fix login error\n");
    expect(await store.readState<{ status: string; phase: string }>()).toEqual({
      status: "PREPARE_RUN",
      phase: "requirements"
    });
    expect(await store.readJsonArtifact<{ title: string }>("requirements")).toEqual({
      title: "Fix login error"
    });
    expect((await readFile(store.paths.eventsFile, "utf8")).trim().split("\n")).toHaveLength(2);
    expect((await readFile(store.paths.protocolEventsFile, "utf8")).trim()).toContain("turn/start");
  });

  it("opens an existing run and reads artifacts safely", async () => {
    const runRoot = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-runs-")));
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-153000-existing"
    });

    await store.writeState({ status: "done" });
    await store.writeJsonArtifact("requirements", { title: "Existing run" });
    await store.writePlanMarkdown("# Existing Plan\n");

    const reopened = ArtifactStore.open(store.paths.runDir);

    expect(await reopened.readState<{ status: string }>()).toEqual({ status: "done" });
    expect(await reopened.readJsonArtifact<{ title: string }>("requirements")).toEqual({
      title: "Existing run"
    });
    expect(await reopened.tryReadJsonArtifact("missing")).toBeNull();
    expect(await reopened.readTextArtifact("plan.md")).toBe("# Existing Plan\n");
    expect(await reopened.artifactExists("requirements.json")).toBe(true);
    expect(await reopened.artifactExists("missing.json")).toBe(false);
    expect(await reopened.listArtifacts()).toEqual(["plan.md", "requirements.json"]);
  });

  it("writes and lists nested workstream artifacts", async () => {
    const runRoot = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-runs-")));
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-153000-workstreams"
    });

    await store.writeJsonArtifact("lanes/workstream-1/state", { status: "passed" });
    await store.writeTextArtifact("lanes/workstream-1/patch.diff", "diff --git a/a b/a\n");

    expect(await store.readJsonArtifact<{ status: string }>("lanes/workstream-1/state")).toEqual({
      status: "passed"
    });
    expect(await store.readTextArtifact("lanes/workstream-1/patch.diff")).toBe(
      "diff --git a/a b/a\n"
    );
    expect(await store.listArtifacts()).toEqual(["lanes"]);
    expect(await store.listArtifacts({ recursive: true })).toEqual(
      expect.arrayContaining(["lanes/workstream-1/patch.diff", "lanes/workstream-1/state.json"])
    );
  });

  it("serializes concurrent state updates and keeps state JSON readable", async () => {
    const runRoot = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-runs-")));
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-153000-concurrent-state"
    });
    await store.writeState({ status: "new" });

    await Promise.all([
      ...Array.from({ length: 50 }, (_, index) =>
        store.updateState<Record<string, unknown>>({ [`key_${index}`]: index })
      ),
      ...Array.from({ length: 50 }, () => store.readState<Record<string, unknown>>())
    ]);

    const state = await store.readState<Record<string, unknown>>();
    expect(state?.status).toBe("new");
    for (let index = 0; index < 50; index += 1) {
      expect(state?.[`key_${index}`]).toBe(index);
    }
    expect(JSON.parse(await readFile(store.paths.stateFile, "utf8"))).toEqual(state);
  });

  it("rejects artifact paths that escape the artifacts directory", async () => {
    const runRoot = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-runs-")));
    const store = await ArtifactStore.create({ runRoot, runId: "20260507-153000-task" });

    await expect(store.writeJsonArtifact("../outside", {})).rejects.toThrow(/escapes/);
  });
});

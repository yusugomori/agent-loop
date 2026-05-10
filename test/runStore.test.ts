import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import {
  readRunEvents,
  readRunSnapshot,
  resolveRunRef,
  resolveRunRoot
} from "../src/runs/RunStore.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

describe("RunStore", () => {
  it("resolves runs by path, id, and latest", async () => {
    const repo = await createRepo();
    const runRoot = path.join(repo, ".agent-loop", "runs");
    const olderRunDir = await createRun(runRoot, "20260507-120000-older");
    const newerRunDir = await createRun(runRoot, "20260507-130000-newer");

    await expect(resolveRunRoot(repo)).resolves.toBe(runRoot);
    await expect(resolveRunRef({ repo, run: olderRunDir })).resolves.toBe(olderRunDir);
    await expect(resolveRunRef({ repo, run: "20260507-120000-older" })).resolves.toBe(olderRunDir);
    await expect(resolveRunRef({ repo })).resolves.toBe(newerRunDir);
  });

  it("reports a missing run clearly", async () => {
    const repo = await createRepo();

    await expect(resolveRunRef({ repo, run: "missing-run" })).rejects.toThrow(
      /Run not found: missing-run/
    );
  });

  it("reads a typed snapshot with latest artifacts", async () => {
    const repo = await createRepo();
    const runRoot = path.join(repo, ".agent-loop", "runs");
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-140000-snapshot"
    });

    await store.writeInput("# Snapshot task\n");
    await store.writeState({
      run_id: "20260507-140000-snapshot",
      status: "done",
      attempt: 2,
      plan_attempt: 1
    });
    await store.writeJsonArtifact("requirements", requirements());
    await store.writeJsonArtifact("plan", plan());
    await store.writePlanMarkdown("# Snapshot plan\n");
    await store.writeJsonArtifact("verification-1", verification(false));
    await store.writeJsonArtifact("verification-2", verification(true));
    await store.writeJsonArtifact("review-1", review("changes_requested"));
    await store.writeJsonArtifact("review-2", review("approved"));
    await store.writeFinalPatch("diff --git a/README.md b/README.md\n");

    const snapshot = await readRunSnapshot(store.paths.runDir);

    expect(snapshot.runId).toBe("20260507-140000-snapshot");
    expect(snapshot.input).toBe("# Snapshot task\n");
    expect(snapshot.artifactAvailability).toMatchObject({
      requirements: true,
      plan: true,
      planMarkdown: true,
      verifications: 2,
      reviews: 2
    });
    expect(snapshot.latest.requirements?.title).toBe("Snapshot task");
    expect(snapshot.latest.plan?.title).toBe("Snapshot plan");
    expect(snapshot.latest.verification?.ok).toBe(true);
    expect(snapshot.latest.review?.verdict).toBe("approved");
    expect(snapshot.finalPatchExists).toBe(true);
    expect(snapshot.summaryExists).toBe(false);
  });

  it("indexes workstream nested artifacts", async () => {
    const repo = await createRepo();
    const runRoot = path.join(repo, ".agent-loop", "runs");
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-140100-workstream-snapshot"
    });

    await store.writeInput("# Workstream snapshot\n");
    await store.writeState({
      run_id: "20260507-140100-workstream-snapshot",
      status: "done",
      attempt: 1,
      plan_attempt: 1,
      workflow_mode: "workstream"
    });
    await store.writeJsonArtifact("requirements", requirements());
    await store.writeJsonArtifact("plan", plan());
    await store.writeJsonArtifact("lane-plan", { mode: "workstream", lane_count: 1, lanes: [] });
    await store.writeJsonArtifact("lane-evaluation", { lane_count: 1, lanes: [] });
    await store.writeJsonArtifact("integration", { status: "integrated" });
    await store.writeJsonArtifact("verification-final", verification(true));
    await store.writeJsonArtifact("review-final", review("approved"));
    await store.writeJsonArtifact("lanes/workstream-1/implementation", { summary: "done" });
    await store.writeTextArtifact("lanes/workstream-1/patch.diff", "diff --git a/a b/a\n");

    const snapshot = await readRunSnapshot(store.paths.runDir);

    expect(snapshot.artifactFiles).toEqual(
      expect.arrayContaining([
        "lane-plan.json",
        "lane-evaluation.json",
        "integration.json",
        "verification-final.json",
        "review-final.json",
        "lanes/workstream-1/implementation.json",
        "lanes/workstream-1/patch.diff"
      ])
    );
    expect(snapshot.artifactAvailability).toMatchObject({
      lanePlan: true,
      laneEvaluation: true,
      integration: true,
      finalVerification: true,
      finalReview: true,
      laneArtifacts: 2
    });
  });

  it("reads structured and legacy run events without throwing", async () => {
    const repo = await createRepo();
    const runRoot = path.join(repo, ".agent-loop", "runs");
    const store = await ArtifactStore.create({
      runRoot,
      runId: "20260507-140500-events"
    });

    await store.appendEvent({
      type: "phase.started",
      phase: "requirements",
      message: "Requirements started"
    });
    await store.appendEvent({
      method: "turn/start",
      turnId: "turn-1"
    });
    await store.appendEvent("legacy raw line");

    const events = await readRunEvents(store.paths.runDir, 3);

    expect(events).toEqual([
      {
        index: 1,
        event: {
          type: "phase.started",
          phase: "requirements",
          message: "Requirements started"
        }
      },
      {
        index: 2,
        event: {
          method: "turn/start",
          turnId: "turn-1"
        }
      },
      {
        index: 3,
        event: "legacy raw line"
      }
    ]);
  });
});

async function createRepo(): Promise<string> {
  return trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-runst-")));
}

async function createRun(runRoot: string, runId: string): Promise<string> {
  const store = await ArtifactStore.create({
    runRoot,
    runId
  });
  await store.writeState({
    run_id: runId,
    status: "done",
    attempt: 1,
    plan_attempt: 1
  });
  return store.paths.runDir;
}

function requirements() {
  return {
    title: "Snapshot task",
    summary: "Capture a snapshot.",
    goals: ["Capture status"],
    non_goals: [],
    acceptance_criteria: [{ id: "AC-1", description: "Snapshot is readable" }],
    constraints: [],
    test_commands: [],
    risk: "low",
    open_questions: []
  };
}

function plan() {
  return {
    title: "Snapshot plan",
    overview: "Read the snapshot.",
    current_state: ["Run exists"],
    desired_end_state: ["Run is readable"],
    out_of_scope: [],
    phases: [
      {
        id: "P1",
        title: "Read run",
        changes_required: [{ file: "src/runs/RunStore.ts", changes: "Read persisted run data" }],
        automated_verification: ["npm test"],
        manual_verification: [],
        success_criteria: ["Snapshot is readable"]
      }
    ],
    risks: [],
    open_questions: [],
    markdown: "# Snapshot plan\n"
  };
}

function verification(ok: boolean) {
  return {
    ok,
    commands: [],
    command_sources: [],
    command_policy_results: [],
    failed_commands: ok ? [] : ["npm test"],
    diff_stats: {
      files_changed: 1,
      insertions: 2,
      deletions: 0
    },
    risk_flags: [],
    blocking_risk_flags: [],
    nonblocking_risk_flags: [],
    risk_findings: [],
    manual_verification_results: []
  };
}

function review(verdict: "approved" | "changes_requested") {
  return {
    verdict,
    summary: verdict,
    subreview_effective_count: 0,
    subreviews: [],
    blockers:
      verdict === "approved"
        ? []
        : [{ file: "README.md", issue: "Needs update", required_fix: "Update greeting" }],
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

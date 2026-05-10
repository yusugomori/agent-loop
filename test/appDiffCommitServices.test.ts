import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitRun } from "../src/app/commitService.js";
import { renderRunDiff } from "../src/app/diffService.js";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { readRunSnapshot } from "../src/runs/RunStore.js";
import { runCommand } from "../src/utils/exec.js";
import { createMinimalFixtureGitRepo } from "./helpers/gitRepo.js";

describe("app diff and commit services", () => {
  it("renders a final patch with the same output used by the CLI", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const store = await createRun(fixtureRepo, {
      runId: "20260509-120000-service-final-diff",
      status: "done"
    });
    await store.writeFinalPatch("diff --git a/README.md b/README.md\n+service\n");

    await expect(
      renderRunDiff(await readRunSnapshot(store.paths.runDir), { final: true })
    ).resolves.toContain("+service");
  });

  it("renders current worktree modes used by the Electron diff controls", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    await writeFile(
      path.join(fixtureRepo, "README.md"),
      "# Minimal Fixture\n\nDiff modes.\n",
      "utf8"
    );
    const store = await createRun(fixtureRepo, {
      runId: "20260509-120005-service-current-diff",
      status: "done"
    });
    const snapshot = await readRunSnapshot(store.paths.runDir);

    await expect(renderRunDiff(snapshot, { current: true })).resolves.toContain("+Diff modes.");
    await expect(renderRunDiff(snapshot, { nameOnly: true })).resolves.toBe("README.md");
    await expect(renderRunDiff(snapshot, { stat: true })).resolves.toContain("files_changed: 1");
    await expect(renderRunDiff(snapshot, { summary: true })).resolves.toContain("## Changed files");
  });

  it("keeps the sequential lane diff error text", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const store = await createRun(fixtureRepo, {
      runId: "20260509-120010-service-lane-error",
      status: "done"
    });

    await expect(
      renderRunDiff(await readRunSnapshot(store.paths.runDir), { lane: 1 })
    ).rejects.toThrow("--lane requires a workstream run");
  });

  it("commits a completed run and records commit metadata", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    await writeFile(
      path.join(fixtureRepo, "README.md"),
      "# Minimal Fixture\n\nService commit.\n",
      "utf8"
    );
    const store = await createRun(fixtureRepo, {
      runId: "20260509-120020-service-commit",
      status: "done",
      requirementsTitle: "Service commit"
    });

    const result = await commitRun(await readRunSnapshot(store.paths.runDir));

    expect(result.sha).toHaveLength(40);
    expect(result.message).toBe("Service commit");
    const subject = await runCommand({
      command: "git log -1 --pretty=%s",
      cwd: fixtureRepo
    });
    expect(subject.stdout.trim()).toBe("Service commit");
    const state = JSON.parse(await readFile(store.paths.stateFile, "utf8")) as {
      commit_sha?: string;
      commit_message?: string;
    };
    expect(state.commit_sha).toBe(result.sha);
    expect(state.commit_message).toBe("Service commit");
  });
});

async function createRun(
  repoPath: string,
  options: {
    runId: string;
    status: string;
    requirementsTitle?: string;
  }
): Promise<ArtifactStore> {
  const store = await ArtifactStore.create({
    runRoot: path.join(repoPath, ".agent-loop", "runs"),
    runId: options.runId
  });
  await store.writeInput(`# ${options.requirementsTitle ?? "Update greeting"}\n`);
  await store.writeState({
    run_id: options.runId,
    status: options.status,
    attempt: 1,
    plan_attempt: 1,
    repo_root: repoPath,
    worktree_path: repoPath,
    worktree_created: false
  });
  await store.writeJsonArtifact("requirements", {
    title: options.requirementsTitle ?? "Update greeting",
    summary: "Update the greeting.",
    goals: ["Update greeting"],
    non_goals: [],
    acceptance_criteria: [{ id: "AC-1", description: "Greeting is updated" }],
    constraints: [],
    test_commands: [],
    risk: "low",
    open_questions: []
  });
  return store;
}

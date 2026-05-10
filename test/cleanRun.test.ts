import { access } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { WorktreeManager } from "../src/git/WorktreeManager.js";
import { cleanRun } from "../src/runs/cleanRun.js";
import { runCommand } from "../src/utils/exec.js";
import { createFixtureGitRepo, createMinimalFixtureGitRepo } from "./helpers/gitRepo.js";

describe("cleanRun", () => {
  it("removes a created git worktree and run directory", async () => {
    const fixture = await createWorktreeRun("20260507-160000-clean-worktree");

    const report = await cleanRun({
      runDir: fixture.store.paths.runDir
    });

    expect(report.removed).toEqual(
      expect.arrayContaining([fixture.prepared.path, fixture.store.paths.runDir])
    );
    await expectPathMissing(fixture.prepared.path);
    await expectPathMissing(fixture.store.paths.runDir);
    await expectWorktreeListNotToContain(fixture.repoPath, fixture.prepared.path);
  });

  it("removes artifacts but not the repo root for no-worktree runs", async () => {
    const repoPath = await createMinimalFixtureGitRepo();
    const store = await createRunState({
      repoPath,
      runId: "20260507-160100-clean-no-worktree",
      worktreePath: repoPath,
      worktreeCreated: false
    });

    const report = await cleanRun({
      runDir: store.paths.runDir
    });

    expect(report.removed).toContain(store.paths.runDir);
    expect(report.skipped).toEqual(
      expect.arrayContaining([
        {
          path: repoPath,
          reason: "run did not create a worktree"
        }
      ])
    );
    await expect(access(repoPath)).resolves.toBeUndefined();
    await expectPathMissing(store.paths.runDir);
  });

  it("dry-run reports planned removals without removing anything", async () => {
    const fixture = await createWorktreeRun("20260507-160200-clean-dry-run");

    const report = await cleanRun({
      runDir: fixture.store.paths.runDir,
      dryRun: true
    });

    expect(report.dryRun).toBe(true);
    expect(report.planned).toEqual(
      expect.arrayContaining([fixture.prepared.path, fixture.store.paths.runDir])
    );
    expect(report.removed).toEqual([]);
    await expect(access(fixture.prepared.path)).resolves.toBeUndefined();
    await expect(access(fixture.store.paths.runDir)).resolves.toBeUndefined();
    await expectWorktreeListToContain(fixture.repoPath, fixture.prepared.path);
  });

  it("prunes git worktree metadata after removing workstream worktrees", async () => {
    const repoPath = await createMinimalFixtureGitRepo();
    const runId = "20260507-160300-clean-workstream-prune";
    const worktreeRoot = path.join(repoPath, ".agent-loop", "worktrees");
    const lanePath = path.join(worktreeRoot, runId, "workstream-1");
    const integrationPath = path.join(worktreeRoot, runId, "integration");
    const store = await ArtifactStore.create({
      runRoot: path.join(repoPath, ".agent-loop", "runs"),
      runId
    });
    await store.writeState({
      run_id: runId,
      status: "stopped",
      attempt: 1,
      plan_attempt: 1,
      repo_root: repoPath,
      worktree_root: worktreeRoot,
      workflow_mode: "workstream",
      lanes: [
        {
          lane_id: "workstream-1",
          status: "passed",
          attempts: 1,
          worktree_path: lanePath
        }
      ],
      integration: {
        status: "running",
        attempts: 1,
        worktree_path: integrationPath
      },
      final_worktree_path: integrationPath
    });
    const removed: string[] = [];
    let prunedRepoRoot: string | null = null;

    const report = await cleanRun({
      runDir: store.paths.runDir,
      removeArtifacts: false,
      worktreeManager: {
        async removeWorktree(options) {
          removed.push(options.worktreePath);
          return { path: options.worktreePath, stdout: "", stderr: "" };
        },
        async pruneWorktrees(options) {
          prunedRepoRoot = options.repoRoot;
          return { path: options.repoRoot, stdout: "", stderr: "" };
        }
      }
    });

    expect(removed.map((value) => path.resolve(value))).toEqual([
      path.resolve(lanePath),
      path.resolve(integrationPath)
    ]);
    expect(prunedRepoRoot).toBe(repoPath);
    expect(report.removed).toEqual([path.resolve(lanePath), path.resolve(integrationPath)]);
  });
});

async function createWorktreeRun(runId: string): Promise<{
  repoPath: string;
  store: ArtifactStore;
  prepared: {
    path: string;
  };
}> {
  const repoPath = await createFixtureGitRepo("agent-loop-clean-worktree-");
  const store = await ArtifactStore.create({
    runRoot: path.join(repoPath, ".agent-loop", "runs"),
    runId
  });
  await store.writeState({
    run_id: runId,
    status: "done",
    attempt: 1,
    plan_attempt: 1
  });

  const prepared = await new WorktreeManager().prepare({
    repoPath,
    runId,
    worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
    useWorktree: true,
    stateStore: store
  });

  return {
    repoPath,
    store,
    prepared
  };
}

async function createRunState(input: {
  repoPath: string;
  runId: string;
  worktreePath: string;
  worktreeCreated: boolean;
}): Promise<ArtifactStore> {
  const store = await ArtifactStore.create({
    runRoot: path.join(input.repoPath, ".agent-loop", "runs"),
    runId: input.runId
  });
  await store.writeState({
    run_id: input.runId,
    status: "done",
    attempt: 1,
    plan_attempt: 1,
    repo_root: input.repoPath,
    worktree_root: path.join(input.repoPath, ".agent-loop", "worktrees"),
    worktree_path: input.worktreePath,
    worktree_created: input.worktreeCreated
  });
  return store;
}

async function expectPathMissing(filePath: string): Promise<void> {
  await expect(access(filePath)).rejects.toThrow();
}

async function expectWorktreeListToContain(repoPath: string, worktreePath: string): Promise<void> {
  const result = await runCommand({
    command: "git worktree list",
    cwd: repoPath
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(worktreePath);
}

async function expectWorktreeListNotToContain(
  repoPath: string,
  worktreePath: string
): Promise<void> {
  const result = await runCommand({
    command: "git worktree list",
    cwd: repoPath
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain(worktreePath);
}

import { access } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { WorktreeManager } from "../src/git/WorktreeManager.js";
import { runCommand } from "../src/utils/exec.js";
import { createFixtureGitRepo } from "./helpers/gitRepo.js";

describe("WorktreeManager", () => {
  it("creates a worktree in a fixture git repo", async () => {
    const repoPath = await createFixtureGitRepo();
    const manager = new WorktreeManager();

    const prepared = await manager.prepare({
      repoPath,
      runId: "20260507-153000-worktree",
      worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
      useWorktree: true
    });

    expect(prepared.created).toBe(true);
    expect(prepared.repoRoot).toBe(repoPath);
    expect(prepared.path).toBe(
      path.join(repoPath, ".agent-loop", "worktrees", "20260507-153000-worktree")
    );
    await expect(access(path.join(prepared.path, ".git"))).resolves.toBeUndefined();

    const root = await runCommand({
      command: "git rev-parse --show-toplevel",
      cwd: prepared.path
    });
    expect(root.exitCode).toBe(0);
    expect(root.stdout.trim()).toBe(prepared.path);
  });

  it("removes and prunes an agent-loop worktree", async () => {
    const repoPath = await createFixtureGitRepo();
    const manager = new WorktreeManager();
    const prepared = await manager.prepare({
      repoPath,
      runId: "20260507-153000-remove-worktree",
      worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
      useWorktree: true
    });

    await expect(access(prepared.path)).resolves.toBeUndefined();
    await manager.removeWorktree({
      repoRoot: repoPath,
      worktreePath: prepared.path
    });
    await manager.pruneWorktrees({ repoRoot: repoPath });

    await expect(access(prepared.path)).rejects.toThrow();
    const list = await runCommand({
      command: "git worktree list",
      cwd: repoPath
    });
    expect(list.exitCode).toBe(0);
    expect(list.stdout).not.toContain(prepared.path);
  });

  it("creates and removes named workstream and integration worktrees", async () => {
    const repoPath = await createFixtureGitRepo();
    const manager = new WorktreeManager();
    const runId = "20260507-153000-named-worktrees";
    const store = await ArtifactStore.create({
      runRoot: path.join(repoPath, ".agent-loop", "runs"),
      runId
    });
    await store.writeState({ run_id: runId, status: "prepare_run" });

    const firstLane = await manager.prepareNamedWorktree({
      repoPath,
      runId,
      worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
      name: "workstream-1",
      stateStore: store
    });
    const integration = await manager.prepareNamedWorktree({
      repoPath,
      runId,
      worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
      name: "integration",
      stateStore: store
    });

    expect(firstLane.path).toBe(
      path.join(repoPath, ".agent-loop", "worktrees", runId, "workstream-1")
    );
    expect(integration.path).toBe(
      path.join(repoPath, ".agent-loop", "worktrees", runId, "integration")
    );
    await expect(access(path.join(firstLane.path, ".git"))).resolves.toBeUndefined();
    await expect(access(path.join(integration.path, ".git"))).resolves.toBeUndefined();

    const state = await store.readState<Record<string, unknown>>();
    expect(state?.workflow_mode).toBe("workstream");
    expect(state?.worktree_path).toBe(integration.path);
    expect(state?.worktree_created).toBe(true);
    expect(state?.final_worktree_path).toBe(integration.path);
    expect(state?.lanes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lane_id: "workstream-1",
          status: "pending",
          attempts: 0,
          worktree_path: firstLane.path
        })
      ])
    );

    await manager.removeRunWorktrees({
      repoRoot: repoPath,
      worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
      worktreePaths: [firstLane.path, integration.path]
    });

    await expect(access(firstLane.path)).rejects.toThrow();
    await expect(access(integration.path)).rejects.toThrow();
  });

  it("refuses to remove the repository root as a worktree", async () => {
    const repoPath = await createFixtureGitRepo();
    const manager = new WorktreeManager();

    await expect(
      manager.removeWorktree({
        repoRoot: repoPath,
        worktreePath: repoPath
      })
    ).rejects.toThrow(/repository root/);
  });

  it("--no-worktree returns the original repo path", async () => {
    const repoPath = await createFixtureGitRepo();
    const manager = new WorktreeManager();

    const prepared = await manager.prepare({
      repoPath,
      runId: "20260507-153000-no-worktree",
      worktreeRoot: path.join(repoPath, ".agent-loop", "worktrees"),
      useWorktree: false
    });

    expect(prepared).toEqual({
      repoRoot: repoPath,
      path: repoPath,
      created: false,
      baseRef: "HEAD"
    });
  });
});

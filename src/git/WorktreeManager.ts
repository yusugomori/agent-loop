import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import { runCommand, shellQuote } from "../utils/exec.js";
import { gitWithAnySafeDirectory, gitWithSafeDirectory } from "./commands.js";

export type PrepareWorktreeOptions = {
  repoPath: string;
  runId: string;
  worktreeRoot: string;
  useWorktree: boolean;
  baseBranch?: string;
  stateStore?: Pick<ArtifactStore, "updateState">;
};

export type PrepareNamedWorktreeOptions = {
  repoPath: string;
  runId: string;
  worktreeRoot: string;
  name: string;
  baseBranch?: string;
  stateStore?: Pick<ArtifactStore, "readState" | "updateState">;
};

export type PreparedWorktree = {
  repoRoot: string;
  path: string;
  created: boolean;
  baseRef: string;
};

export type RemoveWorktreeOptions = {
  repoRoot: string;
  worktreePath: string;
  worktreeRoot?: string;
  force?: boolean;
};

export type RemoveRunWorktreesOptions = {
  repoRoot: string;
  worktreePaths: string[];
  worktreeRoot?: string;
  force?: boolean;
};

export type WorktreeCommandResult = {
  path: string;
  stdout: string;
  stderr: string;
};

export class WorktreeManager {
  async detectRepoRoot(repoPath: string): Promise<string> {
    const result = await runCommand({
      command: gitWithAnySafeDirectory("rev-parse --show-toplevel"),
      cwd: repoPath
    });

    if (result.exitCode !== 0) {
      throw new Error(`Not a git repository: ${repoPath}\n${result.stderr.trim()}`);
    }

    return result.stdout.trim();
  }

  async prepare(options: PrepareWorktreeOptions): Promise<PreparedWorktree> {
    const repoRoot = await this.detectRepoRoot(options.repoPath);
    const baseRef = options.baseBranch ?? "HEAD";

    if (!options.useWorktree) {
      const result = {
        repoRoot,
        path: repoRoot,
        created: false,
        baseRef
      };
      await this.recordState(options, result);
      return result;
    }

    const worktreeRoot = path.isAbsolute(options.worktreeRoot)
      ? options.worktreeRoot
      : path.resolve(repoRoot, options.worktreeRoot);
    const worktreePath = path.join(worktreeRoot, options.runId);
    await mkdir(worktreeRoot, { recursive: true });

    const addResult = await runCommand({
      command: gitWithSafeDirectory(
        `worktree add ${shellQuote(worktreePath)} ${shellQuote(baseRef)}`,
        repoRoot
      ),
      cwd: repoRoot
    });

    if (addResult.exitCode !== 0) {
      throw new Error(`Failed to create git worktree: ${addResult.stderr.trim()}`);
    }

    const result = {
      repoRoot,
      path: worktreePath,
      created: true,
      baseRef
    };
    await this.recordState(options, result);
    return result;
  }

  async prepareNamedWorktree(options: PrepareNamedWorktreeOptions): Promise<PreparedWorktree> {
    assertWorktreeName(options.name);
    const repoRoot = await this.detectRepoRoot(options.repoPath);
    const baseRef = options.baseBranch ?? "HEAD";
    const worktreeRoot = path.isAbsolute(options.worktreeRoot)
      ? options.worktreeRoot
      : path.resolve(repoRoot, options.worktreeRoot);
    const runWorktreeRoot = path.join(worktreeRoot, options.runId);
    const worktreePath = path.join(runWorktreeRoot, options.name);
    await mkdir(runWorktreeRoot, { recursive: true });

    const addResult = await runCommand({
      command: gitWithSafeDirectory(
        `worktree add ${shellQuote(worktreePath)} ${shellQuote(baseRef)}`,
        repoRoot
      ),
      cwd: repoRoot
    });

    if (addResult.exitCode !== 0) {
      throw new Error(`Failed to create git worktree: ${addResult.stderr.trim()}`);
    }

    const result = {
      repoRoot,
      path: worktreePath,
      created: true,
      baseRef
    };
    await this.recordNamedState(options, result, worktreeRoot);
    return result;
  }

  async removeWorktree(options: RemoveWorktreeOptions): Promise<WorktreeCommandResult> {
    const repoRoot = path.resolve(options.repoRoot);
    const worktreePath = path.resolve(options.worktreePath);
    const worktreeRoot = path.resolve(
      options.worktreeRoot ?? path.join(repoRoot, ".agent-loop", "worktrees")
    );

    if (!options.force) {
      if (worktreePath === repoRoot) {
        throw new Error(`Refusing to remove repository root as a worktree: ${worktreePath}`);
      }
      if (!isPathInside(worktreePath, worktreeRoot)) {
        throw new Error(`Refusing to remove worktree outside ${worktreeRoot}: ${worktreePath}`);
      }
    }

    const result = await runCommand({
      command: gitWithSafeDirectory(
        `worktree remove ${options.force ? "--force " : ""}${shellQuote(worktreePath)}`,
        repoRoot
      ),
      cwd: repoRoot
    });

    if (result.exitCode !== 0) {
      throw new Error(`Failed to remove git worktree: ${result.stderr.trim()}`);
    }

    return {
      path: worktreePath,
      stdout: result.stdout,
      stderr: result.stderr
    };
  }

  async removeRunWorktrees(options: RemoveRunWorktreesOptions): Promise<WorktreeCommandResult[]> {
    const results: WorktreeCommandResult[] = [];
    for (const worktreePath of options.worktreePaths) {
      results.push(
        await this.removeWorktree({
          repoRoot: options.repoRoot,
          worktreePath,
          worktreeRoot: options.worktreeRoot,
          force: options.force
        })
      );
    }
    return results;
  }

  async pruneWorktrees(options: { repoRoot: string }): Promise<WorktreeCommandResult> {
    const repoRoot = path.resolve(options.repoRoot);
    const result = await runCommand({
      command: gitWithSafeDirectory("worktree prune", repoRoot),
      cwd: repoRoot
    });

    if (result.exitCode !== 0) {
      throw new Error(`Failed to prune git worktrees: ${result.stderr.trim()}`);
    }

    return {
      path: repoRoot,
      stdout: result.stdout,
      stderr: result.stderr
    };
  }

  private async recordState(
    options: PrepareWorktreeOptions,
    result: PreparedWorktree
  ): Promise<void> {
    const worktreeRoot = path.isAbsolute(options.worktreeRoot)
      ? options.worktreeRoot
      : path.resolve(result.repoRoot, options.worktreeRoot);
    await options.stateStore?.updateState({
      repo_root: result.repoRoot,
      worktree_root: worktreeRoot,
      worktree_path: result.path,
      worktree_created: result.created,
      worktree_base_ref: result.baseRef,
      updated_at: new Date().toISOString()
    });
  }

  private async recordNamedState(
    options: PrepareNamedWorktreeOptions,
    result: PreparedWorktree,
    worktreeRoot: string
  ): Promise<void> {
    if (!options.stateStore) {
      return;
    }

    const now = new Date().toISOString();
    const current = await options.stateStore.readState<Record<string, unknown>>();
    const baseState = {
      repo_root: result.repoRoot,
      worktree_root: worktreeRoot,
      worktree_base_ref: result.baseRef,
      updated_at: now
    };

    if (options.name.startsWith("workstream-")) {
      const lanes = Array.isArray(current?.lanes) ? [...current.lanes] : [];
      const nextLane = {
        lane_id: options.name,
        status: "pending",
        attempts: 0,
        worktree_path: result.path
      };
      const existingIndex = lanes.findIndex(
        (lane) => isRecord(lane) && lane.lane_id === options.name
      );
      if (existingIndex === -1) {
        lanes.push(nextLane);
      } else {
        lanes[existingIndex] = {
          ...(lanes[existingIndex] as Record<string, unknown>),
          ...nextLane
        };
      }
      await options.stateStore.updateState({
        ...baseState,
        workflow_mode: "workstream",
        lane_count: lanes.length,
        lanes
      });
      return;
    }

    if (options.name === "integration") {
      await options.stateStore.updateState({
        ...baseState,
        workflow_mode: "workstream",
        integration: {
          status: "not_started",
          attempts: 0,
          worktree_path: result.path
        },
        final_worktree_path: result.path,
        worktree_path: result.path,
        worktree_created: result.created
      });
      return;
    }

    await options.stateStore.updateState(baseState);
  }
}

function isPathInside(childPath: string, parentPath: string): boolean {
  const relative = path.relative(parentPath, childPath);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function assertWorktreeName(name: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
    throw new Error(`Invalid worktree name: ${name}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

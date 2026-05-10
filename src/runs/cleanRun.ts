import { access, rm } from "node:fs/promises";
import path from "node:path";
import { ArtifactStore } from "../artifacts/ArtifactStore.js";
import { WorktreeManager } from "../git/WorktreeManager.js";
import type { WorkflowState } from "../workflow/state.js";

export type CleanRunOptions = {
  runDir: string;
  removeArtifacts?: boolean;
  removeWorktree?: boolean;
  force?: boolean;
  dryRun?: boolean;
  worktreeManager?: Pick<WorktreeManager, "removeWorktree" | "pruneWorktrees">;
};

export type CleanRunSkippedPath = {
  path: string;
  reason: string;
};

export type CleanRunReport = {
  runDir: string;
  runId: string;
  dryRun: boolean;
  planned: string[];
  removed: string[];
  skipped: CleanRunSkippedPath[];
};

export async function cleanRun(options: CleanRunOptions): Promise<CleanRunReport> {
  const runDir = path.resolve(options.runDir);
  const store = ArtifactStore.open(runDir);
  const state = await store.readState<WorkflowState>();
  if (!state) {
    throw new Error(`Cannot clean run without state.json: ${runDir}`);
  }

  assertRunDirectoryIsSafe(runDir, state);

  const report: CleanRunReport = {
    runDir,
    runId: state.run_id ?? path.basename(runDir),
    dryRun: options.dryRun === true,
    planned: [],
    removed: [],
    skipped: []
  };

  if (options.removeWorktree ?? true) {
    await cleanWorktree({
      state,
      report,
      force: options.force === true,
      dryRun: report.dryRun,
      worktreeManager: options.worktreeManager ?? new WorktreeManager()
    });
  }

  if (options.removeArtifacts ?? true) {
    if (report.dryRun) {
      report.planned.push(runDir);
    } else {
      await store.updateState<WorkflowState>({
        cleaned_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      });
      await rm(runDir, {
        recursive: true,
        force: true
      });
      report.removed.push(runDir);
    }
  } else {
    report.skipped.push({
      path: runDir,
      reason: "artifact removal disabled"
    });
  }

  return report;
}

async function cleanWorktree(input: {
  state: WorkflowState;
  report: CleanRunReport;
  force: boolean;
  dryRun: boolean;
  worktreeManager: Pick<WorktreeManager, "removeWorktree" | "pruneWorktrees">;
}): Promise<void> {
  const worktreePaths = collectRunWorktreePaths(input.state);
  if (worktreePaths.length === 0) {
    input.report.skipped.push({
      path: "",
      reason: "no recorded worktree paths"
    });
    return;
  }

  if (input.state.worktree_created !== true && input.state.workflow_mode !== "workstream") {
    input.report.skipped.push({
      path: worktreePaths.join(", "),
      reason: "run did not create a worktree"
    });
    return;
  }

  const repoRoot = input.state.repo_root;
  if (!repoRoot) {
    input.report.skipped.push({
      path: worktreePaths.join(", "),
      reason: "no recorded repository root"
    });
    return;
  }

  let removedAny = false;
  for (const worktreePath of worktreePaths) {
    if (path.resolve(worktreePath) === path.resolve(repoRoot) && !input.force) {
      input.report.skipped.push({
        path: worktreePath,
        reason: "refusing to remove repository root"
      });
      continue;
    }

    if (input.dryRun) {
      input.report.planned.push(worktreePath);
      continue;
    }

    await input.worktreeManager.removeWorktree({
      repoRoot,
      worktreePath,
      worktreeRoot: input.state.worktree_root,
      force: input.force
    });
    input.report.removed.push(path.resolve(worktreePath));
    removedAny = true;
  }

  if (removedAny) {
    await input.worktreeManager.pruneWorktrees({ repoRoot });
  }
}

function collectRunWorktreePaths(state: WorkflowState): string[] {
  const paths = [
    ...(state.lanes ?? []).map((lane) => lane.worktree_path),
    state.integration?.worktree_path,
    state.final_worktree_path,
    state.workflow_mode !== "workstream" || state.worktree_created === true
      ? state.worktree_path
      : undefined
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  return [...new Set(paths.map((value) => path.resolve(value)))];
}

function assertRunDirectoryIsSafe(runDir: string, state: WorkflowState): void {
  if (!state.run_id) {
    throw new Error(`Cannot clean run without state.run_id: ${runDir}`);
  }

  if (path.basename(runDir) !== state.run_id) {
    throw new Error(`Run directory does not match state.run_id: ${runDir}`);
  }

  if (state.repo_root && path.resolve(runDir) === path.resolve(state.repo_root)) {
    throw new Error(`Refusing to remove repository root as run artifacts: ${runDir}`);
  }
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

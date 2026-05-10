import { ArtifactStore } from "../artifacts/ArtifactStore.js";
import { createCommit, hasChanges } from "../git/commit.js";
import type { RunSnapshot } from "../runs/RunStore.js";
import type { WorkflowState } from "../workflow/state.js";

export type CommitRunOptions = {
  message?: string;
  allowStopped?: boolean;
};

export type CommitRunResult = {
  runDir: string;
  sha: string;
  message: string;
};

export async function commitRun(
  snapshot: RunSnapshot,
  options: CommitRunOptions = {}
): Promise<CommitRunResult> {
  const state = snapshot.state;
  if (!state) {
    throw new Error(`Run has no state.json: ${snapshot.runDir}`);
  }
  if (state.commit_sha) {
    throw new Error(`Run was already committed: ${state.commit_sha}`);
  }
  if (state.workflow_mode === "workstream") {
    if (state.status !== "done") {
      throw new Error("Workstream runs can only be committed after status is done");
    }
    if (state.integration?.status !== "completed") {
      throw new Error("Workstream run has no completed integration to commit");
    }
  }
  if (state.status !== "done" && options.allowStopped !== true) {
    throw new Error(`Run status is ${state.status}; use --allow-stopped to commit anyway`);
  }

  const cwd =
    state.workflow_mode === "workstream"
      ? (state.final_worktree_path ?? state.integration?.worktree_path)
      : state.worktree_path;
  if (!cwd) {
    throw new Error(`Run has no recorded worktree path: ${snapshot.runDir}`);
  }
  if (!(await hasChanges(cwd))) {
    throw new Error(`No changes to commit in ${cwd}`);
  }

  const message = options.message ?? defaultCommitMessage(snapshot);
  const commit = await createCommit({
    cwd,
    message
  });
  await ArtifactStore.open(snapshot.runDir).updateState<WorkflowState>({
    commit_sha: commit.sha,
    commit_message: commit.message,
    updated_at: new Date().toISOString()
  });

  return {
    runDir: snapshot.runDir,
    sha: commit.sha,
    message: commit.message
  };
}

export function defaultCommitMessage(snapshot: RunSnapshot): string {
  return (
    snapshot.latest.requirements?.title ??
    snapshot.latest.plan?.title ??
    `Agent loop run ${snapshot.runId}`
  );
}

import { readFile } from "node:fs/promises";
import path from "node:path";
import { getDiffNameOnly, getDiffPatch, getDiffStat, getDiffSummary } from "../git/diff.js";
import type { RunSnapshot } from "../runs/RunStore.js";

export type RenderRunDiffOptions = {
  final?: boolean;
  current?: boolean;
  stat?: boolean;
  nameOnly?: boolean;
  summary?: boolean;
  lane?: number;
  integration?: boolean;
};

export async function renderRunDiff(
  snapshot: RunSnapshot,
  options: RenderRunDiffOptions
): Promise<string> {
  if (options.final && options.current) {
    throw new Error("choose only one of --final or --current");
  }
  if (options.lane !== undefined && options.integration) {
    throw new Error("choose only one of --lane or --integration");
  }
  if (options.final && (options.stat || options.nameOnly || options.summary)) {
    throw new Error("--stat, --name-only, and --summary require the current worktree diff");
  }
  if (options.lane !== undefined) {
    return renderLaneDiff(snapshot, options.lane, options);
  }
  if (options.integration) {
    if (options.final) {
      return (await readFinalPatch(snapshot)) ?? noDiffMessage(snapshot);
    }
    return renderCurrentDiff(snapshot, options, integrationWorktreePath(snapshot));
  }

  if (options.current || options.stat || options.nameOnly || options.summary) {
    return renderCurrentDiff(snapshot, options);
  }

  const finalPatch = await readFinalPatch(snapshot);
  if (options.final) {
    return finalPatch ?? noDiffMessage(snapshot);
  }
  if (finalPatch) {
    return finalPatch;
  }

  return renderCurrentDiff(snapshot, options);
}

async function renderCurrentDiff(
  snapshot: RunSnapshot,
  options: RenderRunDiffOptions,
  overrideCwd?: string
): Promise<string> {
  const cwd = overrideCwd ?? defaultCurrentWorktreePath(snapshot);
  if (!cwd) {
    return noDiffMessage(snapshot);
  }

  if (options.summary) {
    return getDiffSummary(cwd);
  }
  if (options.nameOnly) {
    const files = await getDiffNameOnly(cwd);
    return files.length > 0 ? files.join("\n") : noDiffMessage(snapshot);
  }
  if (options.stat) {
    const stats = await getDiffStat(cwd);
    return [
      `files_changed: ${stats.files_changed}`,
      `insertions: ${stats.insertions}`,
      `deletions: ${stats.deletions}`
    ].join("\n");
  }

  const patch = await getDiffPatch(cwd);
  return patch.trim().length > 0 ? patch : noDiffMessage(snapshot);
}

async function renderLaneDiff(
  snapshot: RunSnapshot,
  laneNumber: number,
  options: RenderRunDiffOptions
): Promise<string> {
  if (snapshot.state?.workflow_mode !== "workstream") {
    throw new Error("--lane requires a workstream run");
  }
  const laneId = `workstream-${laneNumber}`;
  const lane = snapshot.state.lanes?.find((entry) => entry.lane_id === laneId);
  if (!lane) {
    throw new Error(`Lane ${laneId} was not found in run ${snapshot.runId}`);
  }
  if (options.current || options.stat || options.nameOnly || options.summary) {
    return renderCurrentDiff(snapshot, options, lane.worktree_path);
  }

  const patch = await readArtifactTextIfExists(snapshot, `lanes/${laneId}/patch.diff`);
  if (patch && patch.trim().length > 0) {
    return patch;
  }

  return lane.worktree_path
    ? renderCurrentDiff(snapshot, options, lane.worktree_path)
    : noDiffMessage(snapshot);
}

function defaultCurrentWorktreePath(snapshot: RunSnapshot): string | undefined {
  const state = snapshot.state;
  if (!state) {
    return undefined;
  }
  if (state.workflow_mode === "workstream") {
    return state.final_worktree_path ?? state.integration?.worktree_path;
  }
  return state.worktree_path;
}

function integrationWorktreePath(snapshot: RunSnapshot): string | undefined {
  const state = snapshot.state;
  return state?.final_worktree_path ?? state?.integration?.worktree_path;
}

async function readArtifactTextIfExists(
  snapshot: RunSnapshot,
  artifactName: string
): Promise<string | null> {
  if (!snapshot.artifactFiles.includes(artifactName)) {
    return null;
  }
  return readFile(path.join(snapshot.artifactsDir, artifactName), "utf8");
}

async function readFinalPatch(snapshot: RunSnapshot): Promise<string | null> {
  if (!snapshot.finalPatchExists) {
    return null;
  }

  const patch = await readFile(snapshot.finalPatchPath, "utf8");
  return patch.trim().length > 0 ? patch : null;
}

function noDiffMessage(snapshot: RunSnapshot): string {
  return `No diff available for run ${snapshot.runId}.`;
}

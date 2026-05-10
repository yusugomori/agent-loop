import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type {
  ExecutionPolicy,
  ImplementationPlan,
  ImplementationReport,
  IntegrationReport,
  LaneEvaluation,
  LanePlan,
  PlanReviewDecision,
  RequirementSpec,
  ResearchBrief,
  ReviewDecision,
  VerificationReport
} from "../schemas/index.js";
import { type NormalizedWorkflowInput, titleFromMarkdown } from "./input.js";
import type { WorkflowState } from "./state.js";

export type PersistedArtifact<T> = {
  name: string;
  path: string;
  value: T;
  index?: number;
};

export type ResumePoint =
  | "implement"
  | "verify"
  | "review"
  | "lane_plan"
  | "lane"
  | "integration"
  | "final_verification"
  | "final_review"
  | "force_required"
  | "done"
  | "refuse";

export type WorkflowSnapshot = {
  runDir: string;
  normalizedInput: NormalizedWorkflowInput;
  state: WorkflowState;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  planReview: PersistedArtifact<PlanReviewDecision>;
  executionPolicy: PersistedArtifact<ExecutionPolicy>;
  latestImplementation: PersistedArtifact<ImplementationReport> | null;
  latestVerification: PersistedArtifact<VerificationReport> | null;
  latestReview: PersistedArtifact<ReviewDecision> | null;
  lanePlan: PersistedArtifact<LanePlan> | null;
  laneEvaluation: PersistedArtifact<LaneEvaluation> | null;
  integrationReport: PersistedArtifact<IntegrationReport> | null;
  finalVerification: PersistedArtifact<VerificationReport> | null;
  finalReview: PersistedArtifact<ReviewDecision> | null;
  worktreePath: string;
  repoRoot: string;
};

export class MissingResumeArtifactsError extends Error {
  readonly missing: string[];

  constructor(missing: string[]) {
    super(`Cannot resume; missing required artifacts: ${missing.join(", ")}`);
    this.name = "MissingResumeArtifactsError";
    this.missing = missing;
  }
}

export async function readWorkflowSnapshot(store: ArtifactStore): Promise<WorkflowSnapshot> {
  const missing: string[] = [];
  const state = await readState(store, missing);
  const inputContent = await readInput(store, missing);
  const requirements = await readRequiredArtifactOrRecord<RequirementSpec>(
    store,
    "requirements",
    missing
  );
  const research = await readRequiredArtifactOrRecord<ResearchBrief>(store, "research", missing);
  const plan = await readRequiredArtifactOrRecord<ImplementationPlan>(store, "plan", missing);
  const planReview = await readLatestRequired<PlanReviewDecision>(store, "plan-review", missing);
  const executionPolicy = await readLatestRequired<ExecutionPolicy>(
    store,
    "execution-policy",
    missing
  );

  if (state && !state.repo_root) {
    missing.push("state.repo_root");
  }
  if (state && !state.worktree_path && state.workflow_mode !== "workstream") {
    missing.push("state.worktree_path");
  }

  const worktreePath =
    state?.workflow_mode === "workstream"
      ? (state.final_worktree_path ?? state.worktree_path ?? state.repo_root)
      : state?.worktree_path;

  if (
    missing.length > 0 ||
    !state ||
    inputContent === null ||
    !requirements ||
    !research ||
    !plan ||
    !planReview ||
    !executionPolicy ||
    !state.repo_root ||
    !worktreePath
  ) {
    throw new MissingResumeArtifactsError(missing);
  }

  return {
    runDir: store.paths.runDir,
    normalizedInput: {
      source: "task",
      content: inputContent,
      titleHint: titleFromMarkdown(inputContent)
    },
    state,
    requirements,
    research,
    plan,
    planReview,
    executionPolicy,
    latestImplementation: await readLatestArtifactByPrefix<ImplementationReport>(
      store,
      "implementation"
    ),
    latestVerification: await readLatestArtifactByPrefix<VerificationReport>(store, "verification"),
    latestReview: await readLatestArtifactByPrefix<ReviewDecision>(store, "review"),
    lanePlan: await readOptionalArtifact<LanePlan>(store, "lane-plan"),
    laneEvaluation: await readOptionalArtifact<LaneEvaluation>(store, "lane-evaluation"),
    integrationReport: await readOptionalArtifact<IntegrationReport>(store, "integration"),
    finalVerification: await readOptionalArtifact<VerificationReport>(store, "verification-final"),
    finalReview: await readOptionalArtifact<ReviewDecision>(store, "review-final"),
    worktreePath,
    repoRoot: state.repo_root
  };
}

export async function readLatestArtifactByPrefix<T>(
  store: ArtifactStore,
  prefix: string
): Promise<PersistedArtifact<T> | null> {
  const artifact = latestArtifactName(await store.listArtifacts(), prefix);
  if (!artifact) {
    return null;
  }

  return {
    name: artifact.name,
    path: path.join(store.paths.artifactsDir, artifact.name),
    value: await store.readJsonArtifact<T>(artifact.name),
    index: artifact.index
  };
}

export async function readRequiredArtifact<T>(store: ArtifactStore, name: string): Promise<T> {
  const value = await store.tryReadJsonArtifact<T>(name);
  if (!value) {
    throw new MissingResumeArtifactsError([artifactJsonName(name)]);
  }
  return value;
}

export function determineResumePoint(snapshot: WorkflowSnapshot): ResumePoint {
  if (snapshot.state.workflow_mode === "workstream") {
    return determineWorkstreamResumePoint(snapshot);
  }

  const status = snapshot.state.status;
  if (status === "dry_run_complete" || status === "plan_ready") {
    return "implement";
  }
  if (status === "implement_running") {
    return hasImplementationForCurrentAttempt(snapshot) ? "verify" : "implement";
  }
  if (status === "verify_running") {
    if (!hasImplementationForCurrentAttempt(snapshot)) {
      return "implement";
    }
    return hasVerificationForCurrentAttempt(snapshot) ? "review" : "verify";
  }
  if (status === "review_running") {
    if (!hasImplementationForCurrentAttempt(snapshot)) {
      return "implement";
    }
    if (!hasVerificationForCurrentAttempt(snapshot)) {
      return "verify";
    }
    return "review";
  }
  if (status === "stopped" || status === "max_iterations_reached") {
    return "force_required";
  }
  if (status === "done") {
    return "done";
  }
  return "refuse";
}

function determineWorkstreamResumePoint(snapshot: WorkflowSnapshot): ResumePoint {
  const status = snapshot.state.status;
  if (status === "done") {
    return "done";
  }
  if (status === "dry_run_complete" || status === "plan_ready") {
    return "implement";
  }
  if (status === "lane_plan_running" || status === "lane_plan_ready") {
    return "lane_plan";
  }
  if (
    status === "lane_implementation_running" ||
    status === "lane_verify_running" ||
    status === "lane_review_running" ||
    status === "lanes_ready"
  ) {
    return status === "lanes_ready" ? "integration" : "lane";
  }
  if (status === "integration_running" || status === "integration_ready") {
    return status === "integration_ready" ? "final_verification" : "integration";
  }
  if (status === "final_verify_running") {
    return "final_verification";
  }
  if (status === "final_review_running") {
    return "final_review";
  }
  if (status === "stopped" || status === "max_iterations_reached") {
    return snapshot.state.resume_point ?? "force_required";
  }
  if (
    status === "implement_running" ||
    status === "verify_running" ||
    status === "review_running"
  ) {
    return "lane";
  }
  return "refuse";
}

function hasImplementationForCurrentAttempt(snapshot: WorkflowSnapshot): boolean {
  return (
    snapshot.latestImplementation !== null &&
    snapshot.latestImplementation.index === currentAttempt(snapshot.state)
  );
}

function hasVerificationForCurrentAttempt(snapshot: WorkflowSnapshot): boolean {
  return (
    snapshot.latestVerification !== null &&
    snapshot.latestVerification.index === currentAttempt(snapshot.state)
  );
}

function currentAttempt(state: WorkflowState): number {
  return Math.max(1, state.attempt || 1);
}

async function readState(store: ArtifactStore, missing: string[]): Promise<WorkflowState | null> {
  const state = await store.readState<WorkflowState>();
  if (!state) {
    missing.push("state.json");
  }
  return state;
}

async function readInput(store: ArtifactStore, missing: string[]): Promise<string | null> {
  try {
    const content = await readFile(store.paths.inputFile, "utf8");
    return content.endsWith("\n") ? content : `${content}\n`;
  } catch (error) {
    if (isNotFound(error)) {
      missing.push("input.md");
      return null;
    }
    throw error;
  }
}

async function readRequiredArtifactOrRecord<T>(
  store: ArtifactStore,
  name: string,
  missing: string[]
): Promise<T | null> {
  try {
    return await readRequiredArtifact<T>(store, name);
  } catch (error) {
    if (error instanceof MissingResumeArtifactsError) {
      missing.push(...error.missing);
      return null;
    }
    throw error;
  }
}

async function readLatestRequired<T>(
  store: ArtifactStore,
  prefix: string,
  missing: string[]
): Promise<PersistedArtifact<T> | null> {
  const artifact = await readLatestArtifactByPrefix<T>(store, prefix);
  if (!artifact) {
    missing.push(`${prefix}-*.json`);
  }
  return artifact;
}

async function readOptionalArtifact<T>(
  store: ArtifactStore,
  name: string
): Promise<PersistedArtifact<T> | null> {
  const value = await store.tryReadJsonArtifact<T>(name);
  if (!value) {
    return null;
  }
  return {
    name: artifactJsonName(name),
    path: path.join(store.paths.artifactsDir, artifactJsonName(name)),
    value
  };
}

function latestArtifactName(
  artifactFiles: string[],
  prefix: string
): { name: string; index?: number; rank: number } | null {
  const candidates = artifactFiles
    .map((name) => scoreArtifactName(name, prefix))
    .filter((value): value is { name: string; index?: number; rank: number } => value !== null)
    .sort((left, right) => right.rank - left.rank || right.name.localeCompare(left.name));
  return candidates[0] ?? null;
}

function scoreArtifactName(
  name: string,
  prefix: string
): { name: string; index?: number; rank: number } | null {
  const match = new RegExp(`^${escapeRegExp(prefix)}-(.+)\\.json$`).exec(name);
  if (!match) {
    return null;
  }

  const suffix = match[1];
  const numeric = Number(suffix);
  if (Number.isInteger(numeric)) {
    return {
      name,
      index: numeric,
      rank: numeric
    };
  }

  if (suffix === "initial") {
    return {
      name,
      rank: 0
    };
  }

  const revision = /^revision-(\d+)$/.exec(suffix);
  if (revision) {
    return {
      name,
      index: Number(revision[1]) + 1,
      rank: Number(revision[1]) + 1
    };
  }

  return {
    name,
    rank: -1
  };
}

function artifactJsonName(name: string): string {
  return name.endsWith(".json") ? name : `${name}.json`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

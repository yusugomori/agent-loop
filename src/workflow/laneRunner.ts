import { access } from "node:fs/promises";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { CodexRunner } from "../codex/CodexRunner.js";
import type { AgentLoopConfig } from "../config.js";
import { getDiffSummary, writePatch } from "../git/diff.js";
import type { WorktreeManager } from "../git/WorktreeManager.js";
import type { RunTelemetry } from "../observability/runtime.js";
import { buildLaneImplementerPrompt } from "../prompts/laneImplementer.js";
import { buildReviewNormalizerPrompt } from "../prompts/reviewNormalizer.js";
import {
  type ExecutionPolicy,
  type ImplementationPlan,
  type ImplementationReport,
  ImplementationReportSchema,
  type LaneEvaluation,
  type LanePlan,
  type RequirementSpec,
  type ResearchBrief,
  type ReviewDecision,
  ReviewDecisionSchema,
  type VerificationReport
} from "../schemas/index.js";
import type { ResolvedPhaseSkill, WorkflowPhase } from "../skills/PhaseSkillRegistry.js";
import type { runVerifier as runDefaultVerifier } from "../verifier/runVerifier.js";
import { codexTurnPolicyFor } from "./codexTurnPolicy.js";
import { createConcurrencyLimiter } from "./concurrency.js";
import { laneArtifactName, laneArtifactPrefix } from "./laneArtifacts.js";
import { checkLaneScope, type LaneScopeFindings } from "./laneScope.js";
import { executableLaneVerificationHints } from "./laneVerificationHints.js";
import type { WorkflowState } from "./state.js";

export type RunWorkstreamLanesInput = {
  repoPath: string;
  runId: string;
  worktreeRoot: string;
  baseBranch?: string;
  store: ArtifactStore;
  config: AgentLoopConfig;
  runner: CodexRunner;
  telemetry: RunTelemetry;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  verifier: typeof runDefaultVerifier;
  cliTests: string[];
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  executionPolicy: ExecutionPolicy;
  lanePlan: LanePlan;
  worktreeManager: WorktreeManager;
  existingEvaluation?: LaneEvaluation | null;
};

type LaneRunResult = LaneEvaluation["lanes"][number] & {
  required: boolean;
};

type LaneRuntime = {
  lane: LanePlan["lanes"][number];
  worktreePath: string;
  implementerThreadId: string;
  reviewerThreadId: string;
};

export async function runWorkstreamLanes(input: RunWorkstreamLanesInput): Promise<LaneEvaluation> {
  assertLaneParallelismWithinCap(input);
  await warnLaneParallelismQueueing(input);
  const existing = new Map(
    input.existingEvaluation?.lanes.map((lane) => [lane.lane_id, lane]) ?? []
  );
  const runtimes: LaneRuntime[] = [];

  for (const lane of input.lanePlan.lanes) {
    const existingLane = existing.get(lane.lane_id);
    if (existingLane?.status === "passed" || existingLane?.status === "skipped") {
      continue;
    }
    const worktreePath = await ensureLaneWorktree(input, lane.lane_id);
    const [implementerThread, reviewerThread] = await Promise.all([
      input.runner.startThread({ cwd: worktreePath, name: `implementer:${lane.lane_id}` }),
      input.runner.startThread({ cwd: worktreePath, name: `reviewer:${lane.lane_id}` })
    ]);
    await input.telemetry.threadStarted(
      "implementer",
      implementerThread.id,
      input.skills.implementer
    );
    await input.telemetry.threadStarted("reviewer", reviewerThread.id, input.skills.reviewer);
    runtimes.push({
      lane,
      worktreePath,
      implementerThreadId: implementerThread.id,
      reviewerThreadId: reviewerThread.id
    });
  }

  const limiter = createConcurrencyLimiter(input.config.parallelism.global_max_active_agents);
  const freshResults = await Promise.all(
    runtimes.map((runtime) =>
      limiter(() => runSingleLane(input, runtime, existing.get(runtime.lane.lane_id)))
    )
  );
  const allResults = input.lanePlan.lanes.map((lane) => {
    const fresh = freshResults.find((result) => result.lane_id === lane.lane_id);
    if (fresh) {
      return fresh;
    }
    const previous = existing.get(lane.lane_id);
    if (previous) {
      return {
        ...previous,
        required: !lane.optional
      };
    }
    return {
      lane_id: lane.lane_id,
      status: lane.optional ? "skipped" : "failed",
      attempts: 0,
      patch_artifact: null,
      summary: lane.optional
        ? "Optional lane skipped before execution."
        : "Required lane did not run.",
      changed_files: [],
      unresolved_concerns: ["lane did not run"],
      required: !lane.optional
    } satisfies LaneRunResult;
  });

  const evaluation: LaneEvaluation = {
    lane_count: input.lanePlan.lane_count,
    lanes: allResults.map(({ required: _required, ...lane }) => lane),
    integration_inputs: allResults
      .filter((lane) => lane.status === "passed" && lane.patch_artifact)
      .map((lane) => lane.patch_artifact as string),
    unresolved_risks: allResults.flatMap((lane) => lane.unresolved_concerns)
  };

  await input.store.writeJsonArtifact("lane-evaluation", evaluation);
  await input.telemetry.artifactWritten("implementer", "lane-evaluation.json");
  await updateState(input.store, {
    status: requiredLaneFailed(allResults) ? "stopped" : "lanes_ready",
    stop_reason: requiredLaneFailed(allResults)
      ? "required lane failed after retry exhaustion"
      : undefined,
    resume_point: requiredLaneFailed(allResults) ? "lane" : undefined
  });
  return evaluation;
}

function assertLaneParallelismWithinCap(input: RunWorkstreamLanesInput): void {
  const requested = input.lanePlan.lanes.length;
  const cap = input.config.parallelism.global_max_active_agents;
  if (requested > cap && input.config.parallelism.fail_on_cap_exceeded) {
    throw new Error(`Lane count ${requested} exceeds parallelism.global_max_active_agents ${cap}`);
  }
}

async function warnLaneParallelismQueueing(input: RunWorkstreamLanesInput): Promise<void> {
  const requested = input.lanePlan.lanes.length;
  const cap = input.config.parallelism.global_max_active_agents;
  if (requested <= cap || input.config.parallelism.fail_on_cap_exceeded) {
    return;
  }
  await input.telemetry.workflowEvent({
    type: "agent.activity",
    phase: "implementer",
    level: "warn",
    message: `Lane count ${requested} exceeds active-agent cap ${cap}; queued execution will be used`,
    attributes: {
      requested_lanes: requested,
      active_agent_cap: cap
    }
  });
}

async function runSingleLane(
  input: RunWorkstreamLanesInput,
  runtime: LaneRuntime,
  previous?: LaneEvaluation["lanes"][number]
): Promise<LaneRunResult> {
  const lane = runtime.lane;
  let previousReview: ReviewDecision | undefined;
  const firstAttempt = Math.max(1, (previous?.attempts ?? 0) + 1);
  let lastImplementation: ImplementationReport | null = null;
  let lastVerification: VerificationReport | null = null;
  let lastReview: ReviewDecision | null = null;
  let lastScope: LaneScopeFindings | null = null;

  await input.telemetry.workflowEvent({
    type: "lane.started",
    phase: "implementer",
    message: `Lane ${lane.lane_id} started`,
    attributes: { lane_id: lane.lane_id }
  });

  for (
    let attempt = firstAttempt;
    attempt <= input.config.implementation.max_lane_attempts;
    attempt += 1
  ) {
    await updateLaneState(input.store, lane.lane_id, {
      status: "running",
      attempts: attempt,
      worktree_path: runtime.worktreePath
    });
    lastImplementation = await runLaneImplementation(input, runtime, attempt, previousReview);
    lastScope = await checkLaneScope(runtime.worktreePath, lane);
    await writeLaneJson(input, lane.lane_id, `scope-${attempt}`, lastScope);
    await writeLaneJson(input, lane.lane_id, "scope", lastScope);
    lastVerification = await runLaneVerification(input, runtime, attempt);
    lastReview = hasBlockingRisk(lastVerification)
      ? deterministicLaneRiskStopDecision(lastVerification)
      : await runLaneReview(
          input,
          runtime,
          attempt,
          lastImplementation,
          lastVerification,
          lastScope
        );
    await writeLaneJson(input, lane.lane_id, `review-${attempt}`, lastReview);
    await writeLaneJson(input, lane.lane_id, "review", lastReview);

    if (lanePassed(lastVerification, lastReview)) {
      const patchArtifact = laneArtifactName(lane.lane_id, "patch.diff");
      const patchPath = `${input.store.paths.artifactsDir}/${patchArtifact}`;
      await writePatch(runtime.worktreePath, patchPath);
      await writeLaneJson(input, lane.lane_id, "state", {
        lane_id: lane.lane_id,
        status: "passed",
        attempts: attempt,
        worktree_path: runtime.worktreePath,
        patch_artifact: patchArtifact
      });
      await updateLaneState(input.store, lane.lane_id, {
        status: "passed",
        attempts: attempt,
        worktree_path: runtime.worktreePath,
        latest_artifacts: {
          implementation: `${laneArtifactPrefix(lane.lane_id)}/implementation.json`,
          verification: `${laneArtifactPrefix(lane.lane_id)}/verification.json`,
          review: `${laneArtifactPrefix(lane.lane_id)}/review.json`,
          patch: patchArtifact
        }
      });
      await input.telemetry.workflowEvent({
        type: "lane.completed",
        phase: "implementer",
        message: `Lane ${lane.lane_id} passed`,
        attributes: { lane_id: lane.lane_id, attempts: attempt }
      });
      return {
        lane_id: lane.lane_id,
        status: "passed",
        attempts: attempt,
        patch_artifact: patchArtifact,
        summary: lastReview.summary,
        changed_files: lastScope.changed_files,
        unresolved_concerns: lastScope.warnings,
        required: !lane.optional
      };
    }

    previousReview = lastReview;
    if (attempt < input.config.implementation.max_lane_attempts) {
      await input.telemetry.workflowEvent({
        type: "lane.retry_scheduled",
        phase: "implementer",
        level: "warn",
        message: `Lane ${lane.lane_id} retry scheduled`,
        attributes: { lane_id: lane.lane_id, attempt }
      });
    }
  }

  const attempts = input.config.implementation.max_lane_attempts;
  const status = lane.optional ? "skipped" : "failed";
  await writeLaneJson(input, lane.lane_id, "state", {
    lane_id: lane.lane_id,
    status,
    attempts,
    worktree_path: runtime.worktreePath,
    patch_artifact: null
  });
  await updateLaneState(input.store, lane.lane_id, {
    status,
    attempts,
    worktree_path: runtime.worktreePath
  });
  await input.telemetry.workflowEvent({
    type: lane.optional ? "lane.skipped" : "lane.failed",
    phase: "implementer",
    level: lane.optional ? "warn" : "error",
    message: lane.optional
      ? `Optional lane ${lane.lane_id} skipped after failure`
      : `Required lane ${lane.lane_id} failed`,
    attributes: { lane_id: lane.lane_id, attempts }
  });
  return {
    lane_id: lane.lane_id,
    status,
    attempts,
    patch_artifact: null,
    summary: lastReview?.summary ?? "Lane did not pass.",
    changed_files: lastScope?.changed_files ?? [],
    unresolved_concerns: [
      ...(lastScope?.warnings ?? []),
      ...(lastReview?.blockers.map((blocker) => blocker.issue) ?? []),
      ...verificationPolicyConcerns(lastVerification),
      ...(lastVerification?.failed_commands ?? [])
    ],
    required: !lane.optional
  };
}

async function runLaneImplementation(
  input: RunWorkstreamLanesInput,
  runtime: LaneRuntime,
  attempt: number,
  previousReview?: ReviewDecision
): Promise<ImplementationReport> {
  const lane = runtime.lane;
  const phase = "implementer";
  await input.telemetry.phaseStarted({
    phase,
    status: "lane_implementation_running",
    agent: input.skills.implementer.name,
    threadId: runtime.implementerThreadId,
    attempt,
    message: `Lane ${lane.lane_id} implementation attempt ${attempt} started`,
    attributes: { lane_id: lane.lane_id }
  });
  const implementation = await input.runner.runTurn<ImplementationReport>({
    threadId: runtime.implementerThreadId,
    cwd: runtime.worktreePath,
    ...codexTurnPolicyFor(input.skills.implementer, runtime.worktreePath, input.config),
    input: buildLaneImplementerPrompt({
      skill: input.skills.implementer,
      requirements: input.requirements,
      research: input.research,
      plan: input.plan,
      executionPolicy: input.executionPolicy,
      lanePlan: input.lanePlan,
      lane,
      attempt,
      previousReview
    }),
    outputSchema: ImplementationReportSchema,
    model: input.config.model ?? undefined,
    phase,
    agent: input.skills.implementer.name,
    workflowAttempt: attempt
  });
  await writeLaneJson(input, lane.lane_id, `implementation-${attempt}`, implementation);
  await writeLaneJson(input, lane.lane_id, "implementation", implementation);
  await input.telemetry.phaseCompleted({
    phase,
    agent: input.skills.implementer.name,
    threadId: runtime.implementerThreadId,
    attempt,
    attributes: { lane_id: lane.lane_id }
  });
  return implementation;
}

async function runLaneVerification(
  input: RunWorkstreamLanesInput,
  runtime: LaneRuntime,
  attempt: number
): Promise<VerificationReport> {
  const lane = runtime.lane;
  const phase = "verifier";
  await input.telemetry.phaseStarted({
    phase,
    status: "lane_verify_running",
    agent: input.skills.verifier.name,
    attempt,
    message: `Lane ${lane.lane_id} verification attempt ${attempt} started`,
    attributes: { lane_id: lane.lane_id }
  });
  const verification = await input.verifier({
    cwd: runtime.worktreePath,
    cliCommands: input.cliTests.length > 0 ? input.cliTests : undefined,
    laneCommands:
      input.cliTests.length > 0
        ? undefined
        : executableLaneVerificationHints(lane.verification_hints),
    plan: input.plan,
    requirements: input.requirements,
    research: input.research,
    config: input.config,
    telemetry: input.telemetry,
    attempt,
    laneId: lane.lane_id
  });
  await writeLaneJson(input, lane.lane_id, `verification-${attempt}`, verification);
  await writeLaneJson(input, lane.lane_id, "verification", verification);
  await input.telemetry.phaseCompleted({
    phase,
    agent: input.skills.verifier.name,
    attempt,
    attributes: { lane_id: lane.lane_id }
  });
  return verification;
}

async function runLaneReview(
  input: RunWorkstreamLanesInput,
  runtime: LaneRuntime,
  attempt: number,
  implementation: ImplementationReport,
  verification: VerificationReport,
  scope: LaneScopeFindings
): Promise<ReviewDecision> {
  const lane = runtime.lane;
  const phase = "reviewer";
  await input.telemetry.phaseStarted({
    phase,
    status: "lane_review_running",
    agent: input.skills.reviewer.name,
    threadId: runtime.reviewerThreadId,
    attempt,
    message: `Lane ${lane.lane_id} review attempt ${attempt} started`,
    attributes: { lane_id: lane.lane_id }
  });
  const rawReview = await input.runner.startReview({
    threadId: runtime.implementerThreadId,
    delivery: input.config.review.delivery,
    target: {
      type: input.config.review.target
    }
  });
  const diffSummary = await getDiffSummary(runtime.worktreePath, {
    maxDiffLines: input.config.limits.max_diff_lines
  });
  const review = await input.runner.runTurn<ReviewDecision>({
    threadId: runtime.reviewerThreadId,
    cwd: runtime.worktreePath,
    ...codexTurnPolicyFor(input.skills.reviewer, runtime.worktreePath, input.config),
    input: buildReviewNormalizerPrompt({
      skill: input.skills.reviewer,
      requirements: input.requirements,
      research: input.research,
      plan: input.plan,
      implementation,
      verification,
      rawReview,
      diffSummary,
      attempt,
      reviewSubagentCount: input.config.review.subagent_count,
      reviewMaxSubagentCount: input.config.review.max_subagent_count,
      lanePlan: input.lanePlan,
      lane,
      laneScopeFindings: scope,
      context: "lane"
    }),
    outputSchema: ReviewDecisionSchema,
    model: input.config.model ?? undefined,
    phase,
    agent: input.skills.reviewer.name,
    workflowAttempt: attempt
  });
  await input.telemetry.phaseCompleted({
    phase,
    agent: input.skills.reviewer.name,
    threadId: runtime.reviewerThreadId,
    attempt,
    attributes: { lane_id: lane.lane_id }
  });
  return review;
}

async function ensureLaneWorktree(input: RunWorkstreamLanesInput, laneId: string): Promise<string> {
  const existing = await recordedLaneWorktree(input.store, laneId);
  if (existing && (await pathExists(existing))) {
    return existing;
  }
  const prepared = await input.worktreeManager.prepareNamedWorktree({
    repoPath: input.repoPath,
    runId: input.runId,
    worktreeRoot: input.worktreeRoot,
    name: laneId,
    baseBranch: input.baseBranch,
    stateStore: input.store
  });
  return prepared.path;
}

async function recordedLaneWorktree(store: ArtifactStore, laneId: string): Promise<string | null> {
  const state = await store.readState<WorkflowState>();
  const lane = state?.lanes?.find((entry) => entry.lane_id === laneId);
  return lane?.worktree_path ?? null;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writeLaneJson(
  input: RunWorkstreamLanesInput,
  laneId: string,
  name: string,
  value: unknown
): Promise<void> {
  const artifact = `${laneArtifactName(laneId, name)}.json`;
  await input.store.writeJsonArtifact(laneArtifactName(laneId, name), value);
  await input.telemetry.artifactWritten("implementer", artifact, {
    attributes: { lane_id: laneId }
  });
}

async function updateLaneState(
  store: ArtifactStore,
  laneId: string,
  partial: Partial<NonNullable<WorkflowState["lanes"]>[number]>
): Promise<void> {
  const current = (await store.readState<WorkflowState>()) ?? ({} as WorkflowState);
  const lanes = [...(current.lanes ?? [])];
  const index = lanes.findIndex((lane) => lane.lane_id === laneId);
  const nextLane = {
    ...lanes[index],
    ...partial,
    lane_id: laneId,
    status: partial.status ?? lanes[index]?.status ?? "pending",
    attempts: partial.attempts ?? lanes[index]?.attempts ?? 0
  };
  if (index === -1) {
    lanes.push(nextLane);
  } else {
    lanes[index] = nextLane;
  }
  await updateState(store, {
    workflow_mode: "workstream",
    lane_count: lanes.length,
    lanes
  });
}

async function updateState(store: ArtifactStore, partial: Partial<WorkflowState>): Promise<void> {
  await store.updateState<WorkflowState>({
    ...partial,
    updated_at: new Date().toISOString()
  });
}

function requiredLaneFailed(results: LaneRunResult[]): boolean {
  return results.some((lane) => lane.required && lane.status === "failed");
}

function lanePassed(verification: VerificationReport, review: ReviewDecision): boolean {
  return verification.ok && review.verdict === "approved";
}

function hasBlockingRisk(verification: VerificationReport): boolean {
  return (verification.blocking_risk_flags ?? []).length > 0;
}

function verificationPolicyConcerns(verification: VerificationReport | null): string[] {
  return (
    verification?.command_policy_results
      .filter((result) => result.action === "rejected")
      .map((result) => {
        const command = result.original_command || result.command || "unknown command";
        return `Verifier policy rejected ${result.source} command: ${command}. Reason: ${result.reason}`;
      }) ?? []
  );
}

function deterministicLaneRiskStopDecision(verification: VerificationReport): ReviewDecision {
  const blockers = (verification.risk_findings ?? [])
    .filter((finding) => finding.blocking)
    .map((finding) => ({
      file: finding.path,
      issue: finding.reason,
      required_fix: "Review this lane manually or adjust risk policy config intentionally."
    }));
  return {
    verdict: "stop",
    summary: `Verifier blocked the lane: ${(verification.blocking_risk_flags ?? []).join(", ")}`,
    subreview_effective_count: 0,
    subreviews: [],
    blockers:
      blockers.length > 0
        ? blockers
        : (verification.blocking_risk_flags ?? []).map((flag) => ({
            file: null,
            issue: `Verifier blocked risk flag: ${flag}`,
            required_fix: "Review this lane manually or adjust risk policy config intentionally."
          })),
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

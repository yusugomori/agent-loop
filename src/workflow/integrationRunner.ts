import { access, readFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { CodexRunner } from "../codex/CodexRunner.js";
import type { AgentLoopConfig } from "../config.js";
import {
  applyPatch,
  checkApplyPatch,
  checkReverseApplyPatch,
  getDiffNameOnly,
  getDiffSummary
} from "../git/diff.js";
import type { WorktreeManager } from "../git/WorktreeManager.js";
import type { RunTelemetry } from "../observability/runtime.js";
import { buildIntegratorPrompt, type PatchApplicationReport } from "../prompts/integrator.js";
import { buildReviewNormalizerPrompt } from "../prompts/reviewNormalizer.js";
import {
  type ImplementationPlan,
  type IntegrationReport,
  IntegrationReportSchema,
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
import { decideAfterReview, type ReviewNextAction } from "./decisions.js";
import { dependencyOrderedLanes } from "./lanePlanning.js";
import type { WorkflowState } from "./state.js";

export type IntegrationOutcome =
  | {
      status: "done";
      cwd: string;
      integration: IntegrationReport;
      verification: VerificationReport;
      review: ReviewDecision;
    }
  | {
      status: "stopped";
      cwd: string;
      integration: IntegrationReport;
      verification?: VerificationReport;
      review?: ReviewDecision;
      reason: string;
    }
  | {
      status: "rerun_front_half";
      cwd: string;
      integration: IntegrationReport;
      verification: VerificationReport;
      review: ReviewDecision;
      nextAction: Extract<ReviewNextAction, "requirements" | "research" | "plan">;
    };

export type RunIntegrationInput = {
  repoPath: string;
  runId: string;
  worktreeRoot: string;
  baseBranch?: string;
  store: ArtifactStore;
  config: AgentLoopConfig;
  runner: CodexRunner;
  telemetry: RunTelemetry;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  threads: Record<Exclude<WorkflowPhase, "verifier">, string>;
  verifier: typeof runDefaultVerifier;
  cliTests: string[];
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  lanePlan: LanePlan;
  laneEvaluation: LaneEvaluation;
  worktreeManager: WorktreeManager;
};

export async function runIntegrationAndFinalGate(
  input: RunIntegrationInput
): Promise<IntegrationOutcome> {
  const cwd = await ensureIntegrationWorktree(input);
  await input.telemetry.workflowEvent({
    type: "integration.started",
    phase: "integrator",
    message: "Integration started",
    attributes: { integration_attempt: 1 }
  });
  await updateState(input.store, {
    status: "integration_running",
    workflow_mode: "workstream",
    final_worktree_path: cwd,
    worktree_path: cwd,
    worktree_created: true,
    integration: {
      status: "running",
      attempts: 0,
      worktree_path: cwd
    }
  });

  const patchReport = await applyLanePatches(input, cwd);
  let integration: IntegrationReport | null = null;
  let verification: VerificationReport | undefined;
  let review: ReviewDecision | undefined;

  for (let attempt = 1; attempt <= input.config.integration.max_fix_attempts; attempt += 1) {
    integration = await runIntegratorTurn(input, cwd, patchReport, attempt);
    await updateState(input.store, {
      integration: {
        status: integration.status === "integrated" ? "completed" : "failed",
        attempts: attempt,
        worktree_path: cwd
      }
    });

    if (integration.status === "failed") {
      const reason = integration.remaining_issues[0] ?? "Integrator reported failure";
      await stopped(input, reason, cwd);
      return {
        status: "stopped",
        cwd,
        integration,
        reason
      };
    }

    verification = await runFinalVerification(input, cwd, attempt);
    if ((verification.blocking_risk_flags ?? []).length > 0) {
      review = deterministicFinalRiskStopDecision(verification);
      await input.store.writeJsonArtifact("review-final", review);
      await input.telemetry.artifactWritten("reviewer", "review-final.json");
      await stopped(input, review.summary, cwd);
      return {
        status: "stopped",
        cwd,
        integration,
        verification,
        review,
        reason: review.summary
      };
    }

    review = await runFinalReview(input, cwd, attempt, integration, verification);
    const nextAction = decideAfterReview(review, verification);
    await input.telemetry.decisionMade("reviewer", nextAction, {
      agent: input.skills.reviewer.name,
      threadId: input.threads.reviewer,
      attempt,
      summary: review.summary
    });
    if (nextAction === "done") {
      await input.telemetry.workflowEvent({
        type: "integration.completed",
        phase: "integrator",
        message: "Integration completed",
        attributes: { integration_attempt: attempt }
      });
      await updateState(input.store, {
        status: "integration_ready",
        integration: {
          status: "completed",
          attempts: attempt,
          worktree_path: cwd
        }
      });
      return {
        status: "done",
        cwd,
        integration,
        verification,
        review
      };
    }
    if (nextAction === "requirements" || nextAction === "research" || nextAction === "plan") {
      return {
        status: "rerun_front_half",
        cwd,
        integration,
        verification,
        review,
        nextAction
      };
    }
    if (attempt < input.config.integration.max_fix_attempts && nextAction === "implement") {
      continue;
    }
    await stopped(input, review.summary, cwd);
    return {
      status: "stopped",
      cwd,
      integration,
      verification,
      review,
      reason: review.summary
    };
  }

  const reason = review?.summary ?? "Integration did not reach an approved final review";
  await stopped(input, reason, cwd);
  return {
    status: "stopped",
    cwd,
    integration: integration ?? failedIntegrationReport(reason),
    verification,
    review,
    reason
  };
}

async function ensureIntegrationWorktree(input: RunIntegrationInput): Promise<string> {
  const existing = (await input.store.readState<WorkflowState>())?.integration?.worktree_path;
  if (existing && (await pathExists(existing))) {
    return existing;
  }
  const prepared = await input.worktreeManager.prepareNamedWorktree({
    repoPath: input.repoPath,
    runId: input.runId,
    worktreeRoot: input.worktreeRoot,
    name: "integration",
    baseBranch: input.baseBranch,
    stateStore: input.store
  });
  return prepared.path;
}

async function applyLanePatches(
  input: RunIntegrationInput,
  cwd: string
): Promise<PatchApplicationReport> {
  const report: PatchApplicationReport = {
    applied: [],
    conflicts: []
  };
  const laneResults = new Map(input.laneEvaluation.lanes.map((lane) => [lane.lane_id, lane]));
  const ordered = dependencyOrderedLanes(input.lanePlan);

  for (const lane of ordered) {
    const result = laneResults.get(lane.lane_id);
    if (result?.status !== "passed" || !result.patch_artifact) {
      continue;
    }
    const patchPath = path.join(input.store.paths.artifactsDir, result.patch_artifact);
    const patchContent = await readFile(patchPath, "utf8");
    if (patchContent.trim().length === 0) {
      report.applied.push({
        lane_id: lane.lane_id,
        patch_artifact: result.patch_artifact
      });
      continue;
    }
    const check = await checkApplyPatch(cwd, patchPath);
    if (!check.ok) {
      const reverseCheck = await checkReverseApplyPatch(cwd, patchPath);
      if (reverseCheck.ok) {
        report.applied.push({
          lane_id: lane.lane_id,
          patch_artifact: result.patch_artifact
        });
        continue;
      }
      report.conflicts.push({
        lane_id: lane.lane_id,
        patch_artifact: result.patch_artifact,
        file: null,
        issue: check.stderr.trim() || "git apply --check failed"
      });
      continue;
    }
    await applyPatch(cwd, patchPath);
    report.applied.push({
      lane_id: lane.lane_id,
      patch_artifact: result.patch_artifact
    });
  }

  return report;
}

async function runIntegratorTurn(
  input: RunIntegrationInput,
  cwd: string,
  patchReport: PatchApplicationReport,
  attempt: number
): Promise<IntegrationReport> {
  const phase = "integrator";
  await input.telemetry.phaseStarted({
    phase,
    status: "integration_running",
    agent: input.skills.integrator.name,
    threadId: input.threads.integrator,
    attempt,
    message: `Integration attempt ${attempt} started`,
    attributes: { integration_attempt: attempt }
  });
  const diffSummary = await getDiffSummary(cwd, {
    maxDiffLines: input.config.limits.max_diff_lines
  });
  const integration = await input.runner.runTurn<IntegrationReport>({
    threadId: input.threads.integrator,
    cwd,
    ...codexTurnPolicyFor(input.skills.integrator, cwd, input.config),
    input: buildIntegratorPrompt({
      skill: input.skills.integrator,
      requirements: input.requirements,
      research: input.research,
      plan: input.plan,
      lanePlan: input.lanePlan,
      laneEvaluation: input.laneEvaluation,
      patchReport,
      diffSummary,
      attempt
    }),
    outputSchema: IntegrationReportSchema,
    model: input.config.model ?? undefined,
    phase,
    agent: input.skills.integrator.name,
    workflowAttempt: attempt
  });
  const changedFiles = await getDiffNameOnly(cwd);
  const normalized = {
    ...integration,
    changed_files: integration.changed_files.length > 0 ? integration.changed_files : changedFiles,
    conflicts: [
      ...patchReport.conflicts.map((conflict) => ({
        lane_id: conflict.lane_id,
        file: conflict.file,
        issue: conflict.issue,
        resolution: integration.status === "integrated" ? "resolved by integrator" : null
      })),
      ...integration.conflicts
    ]
  };
  await input.store.writeJsonArtifact("integration", normalized);
  await input.telemetry.artifactWritten(phase, "integration.json", {
    agent: input.skills.integrator.name,
    threadId: input.threads.integrator,
    attempt,
    attributes: { integration_attempt: attempt }
  });
  await input.telemetry.phaseCompleted({
    phase,
    agent: input.skills.integrator.name,
    threadId: input.threads.integrator,
    attempt,
    attributes: { integration_attempt: attempt }
  });
  return normalized;
}

async function runFinalVerification(
  input: RunIntegrationInput,
  cwd: string,
  attempt: number
): Promise<VerificationReport> {
  const phase = "verifier";
  await input.telemetry.workflowEvent({
    type: "final_gate.started",
    phase,
    message: "Final verification started",
    attributes: { gate: "verification" }
  });
  await input.telemetry.phaseStarted({
    phase,
    status: "final_verify_running",
    agent: input.skills.verifier.name,
    attempt,
    message: `Final verification attempt ${attempt} started`
  });
  const verification = await input.verifier({
    cwd,
    cliCommands: input.cliTests,
    plan: input.plan,
    requirements: input.requirements,
    research: input.research,
    config: input.config,
    telemetry: input.telemetry,
    attempt
  });
  await input.store.writeJsonArtifact("verification-final", verification);
  await input.telemetry.artifactWritten(phase, "verification-final.json", {
    agent: input.skills.verifier.name,
    attempt
  });
  await input.telemetry.phaseCompleted({
    phase,
    agent: input.skills.verifier.name,
    attempt
  });
  await input.telemetry.workflowEvent({
    type: "final_gate.completed",
    phase,
    message: "Final verification completed",
    attributes: { gate: "verification", ok: verification.ok }
  });
  return verification;
}

async function runFinalReview(
  input: RunIntegrationInput,
  cwd: string,
  attempt: number,
  integration: IntegrationReport,
  verification: VerificationReport
): Promise<ReviewDecision> {
  const phase = "reviewer";
  await input.telemetry.workflowEvent({
    type: "final_gate.started",
    phase,
    message: "Final review started",
    attributes: { gate: "review" }
  });
  await input.telemetry.phaseStarted({
    phase,
    status: "final_review_running",
    agent: input.skills.reviewer.name,
    threadId: input.threads.reviewer,
    attempt,
    message: `Final review attempt ${attempt} started`
  });
  const rawReview = await input.runner.startReview({
    threadId: input.threads.integrator,
    delivery: input.config.review.delivery,
    target: {
      type: input.config.review.target
    }
  });
  const diffSummary = await getDiffSummary(cwd, {
    maxDiffLines: input.config.limits.max_diff_lines
  });
  const review = await input.runner.runTurn<ReviewDecision>({
    threadId: input.threads.reviewer,
    cwd,
    ...codexTurnPolicyFor(input.skills.reviewer, cwd, input.config),
    input: buildReviewNormalizerPrompt({
      skill: input.skills.reviewer,
      requirements: input.requirements,
      research: input.research,
      plan: input.plan,
      verification,
      rawReview,
      diffSummary,
      attempt,
      reviewSubagentCount: input.config.review.subagent_count,
      reviewMaxSubagentCount: input.config.review.max_subagent_count,
      lanePlan: input.lanePlan,
      laneEvaluation: input.laneEvaluation,
      integrationReport: integration,
      context: "final"
    }),
    outputSchema: ReviewDecisionSchema,
    model: input.config.model ?? undefined,
    phase,
    agent: input.skills.reviewer.name,
    workflowAttempt: attempt
  });
  await input.store.writeJsonArtifact("review-final", review);
  await input.telemetry.artifactWritten(phase, "review-final.json", {
    agent: input.skills.reviewer.name,
    threadId: input.threads.reviewer,
    attempt
  });
  await input.telemetry.phaseCompleted({
    phase,
    agent: input.skills.reviewer.name,
    threadId: input.threads.reviewer,
    attempt
  });
  await input.telemetry.workflowEvent({
    type: "final_gate.completed",
    phase,
    message: "Final review completed",
    attributes: { gate: "review", verdict: review.verdict }
  });
  return review;
}

async function stopped(input: RunIntegrationInput, reason: string, cwd: string): Promise<void> {
  await input.telemetry.workflowEvent({
    type: "integration.failed",
    phase: "integrator",
    level: "error",
    message: reason,
    attributes: { reason }
  });
  await updateState(input.store, {
    status: "stopped",
    stop_reason: reason,
    resume_point: "integration",
    final_worktree_path: cwd,
    worktree_path: cwd,
    integration: {
      status: "failed",
      attempts: input.config.integration.max_fix_attempts,
      worktree_path: cwd
    }
  });
}

function deterministicFinalRiskStopDecision(verification: VerificationReport): ReviewDecision {
  return {
    verdict: "stop",
    summary: `Verifier blocked the final run: ${(verification.blocking_risk_flags ?? []).join(", ")}`,
    subreview_effective_count: 0,
    subreviews: [],
    blockers: (verification.risk_findings ?? [])
      .filter((finding) => finding.blocking)
      .map((finding) => ({
        file: finding.path,
        issue: finding.reason,
        required_fix:
          "Review this final integration manually or adjust risk policy config intentionally."
      })),
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

function failedIntegrationReport(reason: string): IntegrationReport {
  return {
    status: "failed",
    summary: reason,
    applied_lanes: [],
    skipped_lanes: [],
    conflicts: [],
    changed_files: [],
    commands_run: [],
    remaining_issues: [reason]
  };
}

async function updateState(store: ArtifactStore, partial: Partial<WorkflowState>): Promise<void> {
  await store.updateState<WorkflowState>({
    ...partial,
    updated_at: new Date().toISOString()
  });
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

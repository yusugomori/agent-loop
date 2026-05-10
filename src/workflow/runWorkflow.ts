import { access } from "node:fs/promises";
import path from "node:path";
import { ArtifactStore } from "../artifacts/ArtifactStore.js";
import { AppServerClient, type CodexAppServerClient } from "../codex/AppServerClient.js";
import { CodexRunner } from "../codex/CodexRunner.js";
import { loadFakeAppServerClientFromScript } from "../codex/fakeScript.js";
import { type AgentLoopConfig, type AgentLoopMode, loadConfig } from "../config.js";
import { type CreateCommitResult, createCommit, hasChanges } from "../git/commit.js";
import { getDiffSummary, writeFinalPatch as writeGitFinalPatch } from "../git/diff.js";
import { WorktreeManager } from "../git/WorktreeManager.js";
import type {
  AgentLoopLogFormat,
  AgentLoopLogLevel,
  AgentLoopOtelProtocol
} from "../observability/events.js";
import type { AgentLoopSinkRegistration } from "../observability/logger.js";
import { createRunTelemetry, type RunTelemetry } from "../observability/runtime.js";
import { buildImplementerPrompt } from "../prompts/implementer.js";
import { buildLanePlannerPrompt } from "../prompts/lanePlanner.js";
import { buildPlanGatePrompt } from "../prompts/planGate.js";
import { buildPlannerPrompt } from "../prompts/planner.js";
import { buildRequirementsPrompt } from "../prompts/requirements.js";
import { buildResearcherPrompt } from "../prompts/researcher.js";
import { buildReviewNormalizerPrompt } from "../prompts/reviewNormalizer.js";
import { resolveRunRef } from "../runs/RunStore.js";
import {
  type ExecutionPolicy,
  type ImplementationPlan,
  type ImplementationReport,
  ImplementationReportSchema,
  type IntegrationReport,
  type LaneEvaluation,
  type LanePlan,
  LanePlanSchema,
  type PlanReviewDecision,
  PlanReviewDecisionSchema,
  type RequirementSpec,
  RequirementSpecSchema,
  type ResearchBrief,
  ResearchBriefSchema,
  type ReviewDecision,
  ReviewDecisionSchema,
  type VerificationReport
} from "../schemas/index.js";
import {
  PhaseSkillRegistry,
  type ResolvedPhaseSkill,
  type WorkflowPhase
} from "../skills/PhaseSkillRegistry.js";
import {
  evaluateLaneVerificationPolicy,
  type LaneVerificationPolicyReport
} from "../verifier/laneVerificationPolicy.js";
import {
  evaluatePlanVerificationPolicy,
  type PlanVerificationPolicyResult
} from "../verifier/planVerificationPolicy.js";
import { runVerifier as runDefaultVerifier } from "../verifier/runVerifier.js";
import { codexTurnPolicyFor } from "./codexTurnPolicy.js";
import { decideAfterPlanGate, decideAfterReview, hasBlockingRisk } from "./decisions.js";
import { createExecutionPolicy, persistExecutionPolicy } from "./executionPolicy.js";
import { type NormalizedWorkflowInput, normalizeWorkflowInput } from "./input.js";
import { runIntegrationAndFinalGate } from "./integrationRunner.js";
import { createLanePlanningHints, resolveLanePlanningTarget } from "./lanePlanning.js";
import { validateLanePlan } from "./lanePlanValidation.js";
import { runWorkstreamLanes } from "./laneRunner.js";
import {
  determineResumePoint,
  readWorkflowSnapshot,
  type WorkflowSnapshot
} from "./resumeState.js";
import { createRunId } from "./runId.js";
import { initialWorkflowState, type WorkflowState } from "./state.js";
import { writeWorkflowSummary } from "./summary.js";

const YOLO_MODE_WARNING_MESSAGE =
  "YOLO mode enabled: Codex turns will use danger-full-access with approval prompts disabled";

export type RunAgentLoopInput = {
  repo: string;
  requirements?: string;
  task?: string;
  mode?: AgentLoopMode;
  maxIterations: number;
  maxPlanRevisions: number;
  implementationLaneCount?: number;
  tests: string[];
  useWorktree: boolean;
  baseBranch?: string;
  network: boolean;
  autoCommit: boolean;
  configPath?: string;
  dryRun: boolean;
  logLevel?: AgentLoopLogLevel;
  logFormat?: AgentLoopLogFormat;
  debugProtocol?: boolean;
  otelEnabled?: boolean;
  otelEndpoint?: string;
  otelServiceName?: string;
  otelProtocol?: AgentLoopOtelProtocol;
  otelLogs?: boolean;
  otelConsole?: boolean;
};

export type ResumeAgentLoopInput = {
  run: string;
  repo?: string;
  configPath?: string;
  mode?: AgentLoopMode;
  maxIterations?: number;
  tests?: string[];
  network?: boolean;
  autoCommit?: boolean;
  dryRun?: boolean;
  force?: boolean;
  logLevel?: AgentLoopLogLevel;
  logFormat?: AgentLoopLogFormat;
  debugProtocol?: boolean;
  otelEnabled?: boolean;
  otelEndpoint?: string;
  otelServiceName?: string;
  otelProtocol?: AgentLoopOtelProtocol;
  otelLogs?: boolean;
  otelConsole?: boolean;
};

export type RunAgentLoopStatus =
  | "dry_run_complete"
  | "done"
  | "stopped"
  | "max_iterations_reached"
  | "max_plan_revisions_reached";

export type RunAgentLoopResult = {
  status: RunAgentLoopStatus;
  runDir: string;
};

export type RunAgentLoopDependencies = {
  client?: CodexAppServerClient;
  runner?: CodexRunner;
  now?: Date;
  verifier?: typeof runDefaultVerifier;
  worktreeManager?: WorktreeManager;
  eventSinks?: AgentLoopSinkRegistration[];
};

type InitializableClient = CodexAppServerClient & {
  initialize?: () => Promise<unknown>;
  shutdown?: () => Promise<void>;
  flushEvents?: () => Promise<void>;
};

type PhaseThreads = Record<Exclude<WorkflowPhase, "verifier">, string>;

type WorkflowRuntime = {
  store: ArtifactStore;
  config: AgentLoopConfig;
  cwd: string;
  client: CodexAppServerClient;
  runner: CodexRunner;
  threads: PhaseThreads;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  telemetry: RunTelemetry;
  repoRoot: string;
  worktreeManager: WorktreeManager;
  baseBranch?: string;
};

type FrontHalfArtifacts = {
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  planReview: PlanReviewDecision;
  executionPolicy: ExecutionPolicy;
};

type PlanGateResult =
  | {
      status: "approved";
      plan: ImplementationPlan;
      planReview: PlanReviewDecision;
      executionPolicy: ExecutionPolicy;
    }
  | {
      status: "needs_research";
      plan?: ImplementationPlan;
      planReview: PlanReviewDecision;
    }
  | {
      status: "stopped";
      plan?: ImplementationPlan;
      planReview: PlanReviewDecision;
    }
  | {
      status: "max_plan_revisions_reached";
      plan?: ImplementationPlan;
      planReview?: PlanReviewDecision;
    };

export async function runAgentLoop(
  input: RunAgentLoopInput,
  dependencies: RunAgentLoopDependencies = {}
): Promise<RunAgentLoopResult> {
  const config = await loadConfig({
    repo: input.repo,
    configPath: input.configPath,
    mode: input.mode,
    maxIterations: input.maxIterations,
    maxPlanRevisions: input.maxPlanRevisions,
    implementationLaneCount: input.implementationLaneCount,
    tests: input.tests,
    useWorktree: input.useWorktree,
    network: input.network,
    autoCommit: input.autoCommit,
    logLevel: input.logLevel,
    logFormat: input.logFormat,
    debugProtocol: input.debugProtocol,
    otelEnabled: input.otelEnabled,
    otelEndpoint: input.otelEndpoint,
    otelServiceName: input.otelServiceName,
    otelProtocol: input.otelProtocol,
    otelLogs: input.otelLogs,
    otelConsole: input.otelConsole
  });
  assertWorkstreamWorktreeCompatibility(config, { dryRun: input.dryRun });
  const normalizedInput = await normalizeWorkflowInput({
    task: input.task,
    requirements: input.requirements,
    repoPath: config.repoPath
  });
  const runId = createRunId({ title: normalizedInput.titleHint }, dependencies.now);
  const store = await ArtifactStore.create({
    runRoot: config.paths.run_root,
    runId
  });
  await store.writeInput(normalizedInput.content);
  await store.writeState({
    ...initialWorkflowState(runId, dependencies.now),
    config_path: input.configPath
      ? path.resolve(process.cwd(), input.configPath)
      : path.join(config.repoPath, ".agent-loop", "config.yml"),
    run_root: config.paths.run_root,
    agent_loop_mode: config.mode
  } satisfies WorkflowState);
  const telemetry = await createRunTelemetry({
    store,
    config,
    runId,
    now: dependencies.now ? () => dependencies.now as Date : undefined,
    extraSinks: dependencies.eventSinks
  });
  let runtime: WorkflowRuntime | null = null;

  try {
    await telemetry.updateStatus("prepare_run");
    await telemetry.runStarted({
      repo: config.repoPath,
      run_root: config.paths.run_root,
      agent_loop_mode: config.mode
    });
    await emitYoloModeWarning(telemetry, config);

    const worktreeManager = dependencies.worktreeManager ?? new WorktreeManager();
    const workstreamMode = isWorkstreamMode(config) && !input.dryRun;
    const worktree = workstreamMode
      ? await prepareWorkstreamRoot({
          config,
          runId,
          baseBranch: input.baseBranch,
          store,
          worktreeManager
        })
      : await worktreeManager.prepare({
          repoPath: config.repoPath,
          runId,
          worktreeRoot: config.paths.worktree_root,
          useWorktree: config.use_worktree,
          baseBranch: input.baseBranch,
          stateStore: store
        });
    const cwd = worktree.path;

    runtime = await createWorkflowRuntime({
      store,
      config,
      cwd,
      telemetry,
      dependencies,
      repoRoot: worktree.repoRoot,
      worktreeManager,
      baseBranch: input.baseBranch
    });

    let frontHalf: FrontHalfArtifacts;
    try {
      frontHalf = await runFrontHalf({
        ...runtime,
        normalizedInput,
        cliTests: input.tests
      });
    } catch (error) {
      if (error instanceof WorkflowCompletedError) {
        return error.result;
      }
      throw error;
    }

    const requirements = frontHalf.requirements;
    const research = frontHalf.research;
    const plan = frontHalf.plan;
    const planReview = frontHalf.planReview;
    const executionPolicy = frontHalf.executionPolicy;

    if (input.dryRun) {
      await telemetry.updateTerminalStatus("dry_run_complete");
      await telemetry.runCompleted("dry_run_complete");
      return {
        status: "dry_run_complete",
        runDir: store.paths.runDir
      };
    }

    return await runImplementationReviewLoop({
      ...runtime,
      normalizedInput,
      cliTests: input.tests,
      verifier: dependencies.verifier ?? runDefaultVerifier,
      requirements,
      research,
      plan,
      planReview,
      executionPolicy
    });
  } catch (error) {
    await telemetry.runFailed(error);
    throw error;
  } finally {
    if (runtime) {
      await shutdownClient(runtime.client);
    }
    await telemetry.flush();
  }
}

export async function resumeAgentLoop(
  input: ResumeAgentLoopInput,
  dependencies: RunAgentLoopDependencies = {}
): Promise<RunAgentLoopResult> {
  const runDir = await resolveRunRef({
    repo: input.repo ?? ".",
    configPath: input.configPath,
    run: input.run
  });
  const store = ArtifactStore.open(runDir);
  const snapshot = await readWorkflowSnapshot(store);
  const resumePoint = determineResumePoint(snapshot);
  const force = input.force === true;

  if (resumePoint === "done" && !force) {
    throw new Error(`Run is already done: ${runDir}; use --force to resume anyway`);
  }
  if (resumePoint === "force_required" && !force) {
    throw new Error(`Run status is ${snapshot.state.status}; use --force to resume`);
  }
  if (resumePoint === "refuse") {
    throw new Error(`Run status is not resumable: ${snapshot.state.status}`);
  }
  if (input.dryRun) {
    return {
      status: "dry_run_complete",
      runDir
    };
  }

  const config = await loadConfig({
    repo: input.repo ?? snapshot.repoRoot,
    configPath: input.configPath,
    mode: input.mode,
    maxIterations: input.maxIterations,
    tests: input.tests,
    network: input.network,
    autoCommit: input.autoCommit,
    logLevel: input.logLevel,
    logFormat: input.logFormat,
    debugProtocol: input.debugProtocol,
    otelEnabled: input.otelEnabled,
    otelEndpoint: input.otelEndpoint,
    otelServiceName: input.otelServiceName,
    otelProtocol: input.otelProtocol,
    otelLogs: input.otelLogs,
    otelConsole: input.otelConsole
  });
  assertWorkstreamWorktreeCompatibility(config, { dryRun: false });
  await updateState(store, { agent_loop_mode: config.mode });
  const telemetry = await createRunTelemetry({
    store,
    config,
    runId: snapshot.state.run_id,
    now: dependencies.now ? () => dependencies.now as Date : undefined,
    extraSinks: dependencies.eventSinks
  });
  let runtime: WorkflowRuntime | null = null;

  try {
    await telemetry.runStarted({
      repo: config.repoPath,
      mode: "resume",
      agent_loop_mode: config.mode
    });
    await emitYoloModeWarning(telemetry, config);
    await telemetry.workflowEvent({
      type: "resume.point.inferred",
      phase: "summarizer",
      message: `Resume point inferred: ${resumePoint}`,
      attributes: {
        resume_point: resumePoint,
        force
      }
    });
    await telemetry.workflowEvent({
      type: "resume.started",
      phase: "summarizer",
      message: "Resume started",
      attributes: {
        resume_point: resumePoint
      }
    });
    runtime = await createWorkflowRuntime({
      store,
      config,
      cwd:
        snapshot.state.workflow_mode === "workstream" ? snapshot.repoRoot : snapshot.worktreePath,
      telemetry,
      dependencies,
      repoRoot: snapshot.repoRoot,
      worktreeManager: dependencies.worktreeManager ?? new WorktreeManager(),
      baseBranch: snapshot.state.worktree_base_ref
    });
    const startAttempt = resumeStartAttempt(snapshot, resumePoint, force);
    const activeResumePoint = normalizeResumePoint(resumePoint);
    const result = await runImplementationReviewLoop({
      ...runtime,
      normalizedInput: snapshot.normalizedInput,
      cliTests: input.tests ?? [],
      verifier: dependencies.verifier ?? runDefaultVerifier,
      requirements: snapshot.requirements,
      research: snapshot.research,
      plan: snapshot.plan,
      planReview: snapshot.planReview.value,
      executionPolicy: snapshot.executionPolicy.value,
      previousReview: previousReviewForResume(snapshot, startAttempt),
      latestVerification:
        activeResumePoint === "review" ? snapshot.latestVerification?.value : undefined,
      startAttempt,
      resumePoint: activeResumePoint,
      resumeImplementation:
        snapshot.latestImplementation?.index === startAttempt
          ? {
              attempt: startAttempt,
              value: snapshot.latestImplementation.value
            }
          : undefined,
      resumeVerification:
        snapshot.latestVerification?.index === startAttempt
          ? {
              attempt: startAttempt,
              value: snapshot.latestVerification.value
            }
          : undefined,
      resumeLanePlan: snapshot.lanePlan?.value,
      resumeLaneEvaluation: snapshot.laneEvaluation?.value,
      resumeIntegrationReport: snapshot.integrationReport?.value
    });
    await telemetry.workflowEvent({
      type: "resume.completed",
      phase: "summarizer",
      message: `Resume completed with status ${result.status}`,
      attributes: {
        resume_point: resumePoint,
        status: result.status
      }
    });
    return result;
  } catch (error) {
    await telemetry.workflowEvent({
      type: "resume.failed",
      phase: "summarizer",
      level: "error",
      message: error instanceof Error ? error.message : String(error),
      attributes: {
        resume_point: resumePoint
      }
    });
    await telemetry.runFailed(error);
    throw error;
  } finally {
    if (runtime) {
      await shutdownClient(runtime.client);
    }
    await telemetry.flush();
  }
}

function resumeStartAttempt(
  snapshot: WorkflowSnapshot,
  resumePoint: ReturnType<typeof determineResumePoint>,
  force: boolean
): number {
  if (resumePoint === "verify" || resumePoint === "review") {
    return Math.max(1, snapshot.state.attempt || 1);
  }
  if (force && (resumePoint === "force_required" || resumePoint === "done")) {
    return Math.max(1, (snapshot.state.attempt || 0) + 1);
  }
  return Math.max(1, snapshot.state.attempt || 1);
}

function normalizeResumePoint(
  resumePoint: ReturnType<typeof determineResumePoint>
): "implement" | "verify" | "review" {
  if (resumePoint === "verify" || resumePoint === "review") {
    return resumePoint;
  }
  return "implement";
}

function previousReviewForResume(
  snapshot: WorkflowSnapshot,
  startAttempt: number
): ReviewDecision | undefined {
  if (!snapshot.latestReview) {
    return undefined;
  }
  if (snapshot.latestReview.index === undefined || snapshot.latestReview.index < startAttempt) {
    return snapshot.latestReview.value;
  }
  return undefined;
}

async function runFrontHalf(input: {
  runner: CodexRunner;
  store: ArtifactStore;
  config: AgentLoopConfig;
  cwd: string;
  threads: PhaseThreads;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  telemetry: RunTelemetry;
  normalizedInput: NormalizedWorkflowInput;
  cliTests: string[];
  previousReview?: ReviewDecision;
  rerunReason?: string;
}): Promise<{
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  planReview: PlanReviewDecision;
  executionPolicy: ExecutionPolicy;
}> {
  const requirements = await runRequirementsPhase(input);
  const research = await runResearcherPhase({
    ...input,
    threadId: input.threads.researcher,
    skill: input.skills.researcher,
    requirements,
    reason: input.rerunReason
  });
  const planGate = await runPlannerGateUntilReady({
    ...input,
    requirements,
    research,
    previousReview: input.previousReview
  });

  if (planGate.status !== "approved") {
    const result = await finishPlanGateStop(planGate, input.store, input.telemetry);
    throw new WorkflowCompletedError(result);
  }

  return {
    requirements,
    research,
    plan: planGate.plan,
    planReview: planGate.planReview,
    executionPolicy: planGate.executionPolicy
  };
}

async function runImplementationReviewLoop(
  input: WorkflowRuntime & {
    normalizedInput: NormalizedWorkflowInput;
    cliTests: string[];
    verifier: typeof runDefaultVerifier;
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    planReview: PlanReviewDecision;
    executionPolicy: ExecutionPolicy;
    previousReview?: ReviewDecision;
    latestVerification?: VerificationReport;
    startAttempt?: number;
    resumePoint?: "implement" | "verify" | "review";
    resumeImplementation?: {
      attempt: number;
      value: ImplementationReport;
    };
    resumeVerification?: {
      attempt: number;
      value: VerificationReport;
    };
    resumeLanePlan?: LanePlan;
    resumeLaneEvaluation?: LaneEvaluation;
    resumeIntegrationReport?: IntegrationReport;
  }
): Promise<RunAgentLoopResult> {
  if (isWorkstreamMode(input.config)) {
    return await runWorkstreamImplementationReviewLoop(input);
  }

  let requirements = input.requirements;
  let research = input.research;
  let plan = input.plan;
  let planReview = input.planReview;
  let executionPolicy = input.executionPolicy;
  let previousReview = input.previousReview;
  let latestVerification = input.latestVerification;
  const startAttempt = input.startAttempt ?? 1;

  for (let attempt = startAttempt; attempt <= input.config.max_iterations; attempt += 1) {
    await updateState(input.store, { attempt });
    const implementation =
      input.resumeImplementation?.attempt === attempt &&
      (input.resumePoint === "verify" || input.resumePoint === "review")
        ? input.resumeImplementation.value
        : await runImplementationPhase({
            ...input,
            requirements,
            research,
            plan,
            executionPolicy,
            attempt,
            previousReview
          });

    latestVerification =
      input.resumeVerification?.attempt === attempt && input.resumePoint === "review"
        ? input.resumeVerification.value
        : await runVerificationPhase({
            ...input,
            requirements,
            research,
            plan,
            attempt
          });

    if (hasBlockingRisk(latestVerification)) {
      const review = await writeDeterministicRiskStopReview({
        ...input,
        verification: latestVerification,
        attempt
      });
      await input.telemetry.decisionMade("verifier", "stop", {
        agent: input.skills.verifier.name,
        attempt,
        summary: review.summary
      });
      await finishRun({
        status: "stopped",
        store: input.store,
        runner: input.runner,
        cwd: input.cwd,
        skills: input.skills,
        threads: input.threads,
        config: input.config,
        telemetry: input.telemetry,
        requirements,
        plan,
        verification: latestVerification,
        review
      });
      return {
        status: "stopped",
        runDir: input.store.paths.runDir
      };
    }

    const review = await runReviewPhase({
      ...input,
      requirements,
      research,
      plan,
      implementation,
      verification: latestVerification,
      attempt
    });

    const nextAction = decideAfterReview(review, latestVerification);
    await input.telemetry.decisionMade("reviewer", nextAction, {
      agent: input.skills.reviewer.name,
      threadId: input.threads.reviewer,
      attempt,
      summary: review.summary
    });
    if (nextAction === "done") {
      await finishRun({
        status: "done",
        store: input.store,
        runner: input.runner,
        cwd: input.cwd,
        skills: input.skills,
        threads: input.threads,
        config: input.config,
        telemetry: input.telemetry,
        requirements,
        plan,
        verification: latestVerification,
        review
      });
      return {
        status: "done",
        runDir: input.store.paths.runDir
      };
    }

    previousReview = review;

    if (nextAction === "implement") {
      continue;
    }

    if (nextAction === "requirements") {
      const rerun = await runFrontHalf({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threads: input.threads,
        skills: input.skills,
        telemetry: input.telemetry,
        normalizedInput: input.normalizedInput,
        cliTests: input.cliTests,
        previousReview: review,
        rerunReason: review.summary
      });
      requirements = rerun.requirements;
      research = rerun.research;
      plan = rerun.plan;
      planReview = rerun.planReview;
      executionPolicy = rerun.executionPolicy;
      continue;
    }

    if (nextAction === "research") {
      research = await runResearcherPhase({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threadId: input.threads.researcher,
        skill: input.skills.researcher,
        telemetry: input.telemetry,
        requirements,
        reason: review.summary
      });
      const rerun = await runPlannerGateUntilReady({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threads: input.threads,
        skills: input.skills,
        telemetry: input.telemetry,
        requirements,
        research,
        previousReview: review
      });
      if (rerun.status !== "approved") {
        return await finishPlanGateStop(rerun, input.store, input.telemetry);
      }
      plan = rerun.plan;
      planReview = rerun.planReview;
      executionPolicy = rerun.executionPolicy;
      continue;
    }

    if (nextAction === "plan") {
      const rerun = await runPlannerGateUntilReady({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threads: input.threads,
        skills: input.skills,
        telemetry: input.telemetry,
        requirements,
        research,
        previousPlan: plan,
        previousPlanReview: planReview,
        previousReview: review
      });
      if (rerun.status !== "approved") {
        return await finishPlanGateStop(rerun, input.store, input.telemetry);
      }
      plan = rerun.plan;
      planReview = rerun.planReview;
      executionPolicy = rerun.executionPolicy;
      continue;
    }

    await finishRun({
      status: "stopped",
      store: input.store,
      runner: input.runner,
      cwd: input.cwd,
      skills: input.skills,
      threads: input.threads,
      config: input.config,
      telemetry: input.telemetry,
      requirements,
      plan,
      verification: latestVerification,
      review
    });
    return {
      status: "stopped",
      runDir: input.store.paths.runDir
    };
  }

  await finishRun({
    status: "max_iterations_reached",
    store: input.store,
    runner: input.runner,
    cwd: input.cwd,
    skills: input.skills,
    threads: input.threads,
    config: input.config,
    telemetry: input.telemetry,
    requirements,
    plan,
    verification: latestVerification,
    review: previousReview
  });
  return {
    status: "max_iterations_reached",
    runDir: input.store.paths.runDir
  };
}

async function runWorkstreamImplementationReviewLoop(
  input: WorkflowRuntime & {
    normalizedInput: NormalizedWorkflowInput;
    cliTests: string[];
    verifier: typeof runDefaultVerifier;
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    planReview: PlanReviewDecision;
    executionPolicy: ExecutionPolicy;
    previousReview?: ReviewDecision;
    latestVerification?: VerificationReport;
    startAttempt?: number;
    resumePoint?: "implement" | "verify" | "review";
    resumeImplementation?: {
      attempt: number;
      value: ImplementationReport;
    };
    resumeVerification?: {
      attempt: number;
      value: VerificationReport;
    };
    resumeLanePlan?: LanePlan;
    resumeLaneEvaluation?: LaneEvaluation;
    resumeIntegrationReport?: IntegrationReport;
  }
): Promise<RunAgentLoopResult> {
  let requirements = input.requirements;
  let research = input.research;
  let plan = input.plan;
  let planReview = input.planReview;
  let executionPolicy = input.executionPolicy;
  let previousReview = input.previousReview;
  let resumeLanePlan = input.resumeLanePlan;
  let resumeLaneEvaluation = input.resumeLaneEvaluation;
  const startAttempt = input.startAttempt ?? 1;

  for (let attempt = startAttempt; attempt <= input.config.max_iterations; attempt += 1) {
    await updateState(input.store, {
      attempt,
      workflow_mode: "workstream",
      lane_count: input.config.implementation.lane_count
    });

    const lanePlanResult = await runLanePlannerUntilReady({
      ...input,
      requirements,
      research,
      plan,
      attempt,
      resumeLanePlan,
      allowExistingLanePlan: Boolean(resumeLaneEvaluation)
    });
    if (lanePlanResult.status === "stopped") {
      await input.store.writeJsonArtifact("review-final", lanePlanResult.review);
      await input.telemetry.artifactWritten("reviewer", "review-final.json");
      await finishStoppedWorkstreamRun({
        ...input,
        requirements,
        plan,
        review: lanePlanResult.review,
        reason: lanePlanResult.review.summary,
        resumePoint: "lane_plan"
      });
      return {
        status: "stopped",
        runDir: input.store.paths.runDir
      };
    }
    const lanePlan = lanePlanResult.lanePlan;
    resumeLanePlan = undefined;

    const laneEvaluation = await runWorkstreamLanes({
      repoPath: input.repoRoot,
      runId: path.basename(input.store.paths.runDir),
      worktreeRoot: input.config.paths.worktree_root,
      baseBranch: input.baseBranch,
      store: input.store,
      config: input.config,
      runner: input.runner,
      telemetry: input.telemetry,
      skills: input.skills,
      verifier: input.verifier,
      cliTests: input.cliTests,
      requirements,
      research,
      plan,
      executionPolicy,
      lanePlan,
      worktreeManager: input.worktreeManager,
      existingEvaluation: resumeLaneEvaluation ?? null
    });
    resumeLaneEvaluation = undefined;

    if (requiredLaneFailed(laneEvaluation)) {
      const review = laneFailureReview(laneEvaluation);
      await input.store.writeJsonArtifact("review-final", review);
      await input.telemetry.artifactWritten("reviewer", "review-final.json");
      await finishStoppedWorkstreamRun({
        ...input,
        requirements,
        plan,
        review,
        reason: review.summary,
        resumePoint: "lane"
      });
      return {
        status: "stopped",
        runDir: input.store.paths.runDir
      };
    }

    const integration = await runIntegrationAndFinalGate({
      repoPath: input.repoRoot,
      runId: path.basename(input.store.paths.runDir),
      worktreeRoot: input.config.paths.worktree_root,
      baseBranch: input.baseBranch,
      store: input.store,
      config: input.config,
      runner: input.runner,
      telemetry: input.telemetry,
      skills: input.skills,
      threads: input.threads,
      verifier: input.verifier,
      cliTests: input.cliTests,
      requirements,
      research,
      plan,
      lanePlan,
      laneEvaluation,
      worktreeManager: input.worktreeManager
    });

    if (integration.status === "done") {
      await finishRun({
        status: "done",
        store: input.store,
        runner: input.runner,
        cwd: integration.cwd,
        skills: input.skills,
        threads: input.threads,
        config: input.config,
        telemetry: input.telemetry,
        requirements,
        plan,
        verification: integration.verification,
        review: integration.review
      });
      return {
        status: "done",
        runDir: input.store.paths.runDir
      };
    }

    if (integration.status === "stopped") {
      await finishRun({
        status: "stopped",
        store: input.store,
        runner: input.runner,
        cwd: integration.cwd,
        skills: input.skills,
        threads: input.threads,
        config: input.config,
        telemetry: input.telemetry,
        requirements,
        plan,
        verification: integration.verification,
        review: integration.review
      });
      return {
        status: "stopped",
        runDir: input.store.paths.runDir
      };
    }

    previousReview = integration.review;
    if (integration.nextAction === "requirements") {
      const rerun = await runFrontHalf({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threads: input.threads,
        skills: input.skills,
        telemetry: input.telemetry,
        normalizedInput: input.normalizedInput,
        cliTests: input.cliTests,
        previousReview,
        rerunReason: integration.review.summary
      });
      requirements = rerun.requirements;
      research = rerun.research;
      plan = rerun.plan;
      planReview = rerun.planReview;
      executionPolicy = rerun.executionPolicy;
      await resetWorkstreamWorktreesForNextIteration(input, integration.review.summary);
      continue;
    }

    if (integration.nextAction === "research") {
      research = await runResearcherPhase({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threadId: input.threads.researcher,
        skill: input.skills.researcher,
        telemetry: input.telemetry,
        requirements,
        reason: integration.review.summary
      });
      const rerun = await runPlannerGateUntilReady({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threads: input.threads,
        skills: input.skills,
        telemetry: input.telemetry,
        requirements,
        research,
        previousReview
      });
      if (rerun.status !== "approved") {
        return await finishPlanGateStop(rerun, input.store, input.telemetry);
      }
      plan = rerun.plan;
      planReview = rerun.planReview;
      executionPolicy = rerun.executionPolicy;
      await resetWorkstreamWorktreesForNextIteration(input, integration.review.summary);
      continue;
    }

    if (integration.nextAction === "plan") {
      const rerun = await runPlannerGateUntilReady({
        runner: input.runner,
        store: input.store,
        config: input.config,
        cwd: input.cwd,
        threads: input.threads,
        skills: input.skills,
        telemetry: input.telemetry,
        requirements,
        research,
        previousPlan: plan,
        previousPlanReview: planReview,
        previousReview
      });
      if (rerun.status !== "approved") {
        return await finishPlanGateStop(rerun, input.store, input.telemetry);
      }
      plan = rerun.plan;
      planReview = rerun.planReview;
      executionPolicy = rerun.executionPolicy;
      await resetWorkstreamWorktreesForNextIteration(input, integration.review.summary);
    }
  }

  await finishStoppedWorkstreamRun({
    ...input,
    requirements,
    plan,
    review: previousReview,
    reason: "Maximum implementation iterations reached before final approval",
    status: "max_iterations_reached",
    resumePoint: "lane"
  });
  return {
    status: "max_iterations_reached",
    runDir: input.store.paths.runDir
  };
}

type LanePlannerReadyResult =
  | {
      status: "ready";
      lanePlan: LanePlan;
      policyReport: LaneVerificationPolicyReport;
    }
  | {
      status: "stopped";
      review: ReviewDecision;
    };

async function runLanePlannerUntilReady(
  input: WorkflowRuntime & {
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    attempt: number;
    resumeLanePlan?: LanePlan;
    allowExistingLanePlan?: boolean;
  }
): Promise<LanePlannerReadyResult> {
  if (input.resumeLanePlan && input.allowExistingLanePlan) {
    return {
      status: "ready",
      lanePlan: input.resumeLanePlan,
      policyReport: emptyLaneVerificationPolicyReport()
    };
  }

  let previousLanePlan: LanePlan | undefined = input.resumeLanePlan;
  let previousPolicyReport: LaneVerificationPolicyReport | undefined;
  const maxAttempts = Math.max(1, input.config.max_plan_revisions);

  for (let lanePlanAttempt = 1; lanePlanAttempt <= maxAttempts; lanePlanAttempt += 1) {
    const lanePlan =
      previousLanePlan && lanePlanAttempt === 1
        ? validateLanePlan(previousLanePlan, input.config)
        : await runLanePlannerPhase({
            ...input,
            attempt: input.attempt,
            previousLanePlan,
            laneVerificationPolicy: previousPolicyReport,
            lanePlanAttempt
          });
    const policyReport = await evaluateLaneVerificationPolicy({
      cwd: input.cwd,
      lanePlan
    });

    await input.telemetry.workflowEvent({
      type: "lane.plan.policy_checked",
      phase: "lane_planner",
      level: policyReport.ok ? "info" : "warn",
      message: policyReport.ok
        ? "Lane plan verification policy passed"
        : "Lane plan verification policy rejected commands",
      attributes: {
        rejected_count: policyReport.rejected_count,
        lane_plan_attempt: lanePlanAttempt
      }
    });

    if (policyReport.ok) {
      await persistAcceptedLanePlan(input, lanePlan, policyReport);
      return {
        status: "ready",
        lanePlan,
        policyReport
      };
    }

    await persistRejectedLanePlan(input, lanePlan, policyReport, lanePlanAttempt);
    previousLanePlan = lanePlan;
    previousPolicyReport = policyReport;

    if (lanePlanAttempt < maxAttempts) {
      await input.telemetry.workflowEvent({
        type: "lane.plan.revision_requested",
        phase: "lane_planner",
        level: "warn",
        message: "Lane plan revision requested after verification policy rejection",
        attributes: {
          rejected_count: policyReport.rejected_count,
          lane_plan_attempt: lanePlanAttempt
        }
      });
    }
  }

  const finalPolicyReport = previousPolicyReport ?? emptyLaneVerificationPolicyReport();
  await input.telemetry.workflowEvent({
    type: "lane.plan.invalid",
    phase: "lane_planner",
    level: "error",
    message: "Lane plan invalid: unsupported lane verification commands",
    attributes: {
      rejected_count: finalPolicyReport.rejected_count
    }
  });
  await updateState(input.store, {
    status: "stopped",
    stop_reason: "lane plan invalid: unsupported lane verification commands",
    resume_point: "lane_plan"
  });
  return {
    status: "stopped",
    review: lanePlanInvalidReview(finalPolicyReport)
  };
}

async function runLanePlannerPhase(
  input: WorkflowRuntime & {
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    attempt: number;
    previousLanePlan?: LanePlan;
    laneVerificationPolicy?: LaneVerificationPolicyReport;
    lanePlanAttempt?: number;
  }
): Promise<LanePlan> {
  const phase = "lane_planner";
  const skill = input.skills.lane_planner;
  const hints = createLanePlanningHints({
    requirements: input.requirements,
    plan: input.plan
  });
  const target = resolveLanePlanningTarget({
    requestedLaneCount: input.config.implementation.lane_count,
    maxLaneCount: input.config.implementation.max_lane_count,
    hints,
    plan: input.plan
  });
  try {
    await input.telemetry.workflowEvent({
      type: "lane.plan.started",
      phase,
      message: "Lane planning started",
      attributes: {
        lane_count: input.config.implementation.lane_count,
        max_lane_count: input.config.implementation.max_lane_count,
        effective_lane_count: target.effective_lane_count,
        lane_plan_attempt: input.lanePlanAttempt ?? 1
      }
    });
    await input.telemetry.phaseStarted({
      phase,
      status: "lane_plan_running",
      agent: skill.name,
      threadId: input.threads.lane_planner,
      attempt: input.attempt,
      message: `Lane planning attempt ${input.attempt} started`
    });
    const lanePlan = await input.runner.runTurn<LanePlan>({
      threadId: input.threads.lane_planner,
      cwd: input.cwd,
      ...codexTurnPolicyFor(skill, input.cwd, input.config),
      input: buildLanePlannerPrompt({
        skill,
        requirements: input.requirements,
        research: input.research,
        plan: input.plan,
        hints,
        target,
        implementation: input.config.implementation,
        previousLanePlan: input.previousLanePlan,
        laneVerificationPolicy: input.laneVerificationPolicy,
        lanePlanAttempt: input.lanePlanAttempt
      }),
      outputSchema: LanePlanSchema,
      model: input.config.model ?? undefined,
      phase,
      agent: skill.name,
      workflowAttempt: input.attempt
    });
    const validated = validateLanePlan(lanePlan, input.config);
    await input.telemetry.phaseCompleted({
      phase,
      agent: skill.name,
      threadId: input.threads.lane_planner,
      attempt: input.attempt
    });
    return validated;
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: skill.name,
      threadId: input.threads.lane_planner,
      attempt: input.attempt,
      error
    });
    throw error;
  }
}

async function persistAcceptedLanePlan(
  input: WorkflowRuntime,
  lanePlan: LanePlan,
  policyReport: LaneVerificationPolicyReport
): Promise<void> {
  const phase = "lane_planner";
  const skill = input.skills.lane_planner;
  await input.store.writeJsonArtifact("lane-verification-policy", policyReport);
  await input.telemetry.artifactWritten(phase, "lane-verification-policy.json", {
    agent: skill.name,
    threadId: input.threads.lane_planner
  });
  await input.store.writeJsonArtifact("lane-plan", lanePlan);
  await input.telemetry.artifactWritten(phase, "lane-plan.json", {
    agent: skill.name,
    threadId: input.threads.lane_planner
  });
  await input.telemetry.workflowEvent({
    type: "lane.plan.completed",
    phase,
    message: "Lane planning completed",
    attributes: {
      lane_count: lanePlan.lane_count,
      requested_lane_count: input.config.implementation.lane_count
    }
  });
  await updateState(input.store, {
    status: "lane_plan_ready",
    workflow_mode: "workstream",
    lane_count: lanePlan.lane_count,
    lanes: lanePlan.lanes.map((lane) => ({
      lane_id: lane.lane_id,
      status: "pending",
      attempts: 0
    }))
  });
}

async function persistRejectedLanePlan(
  input: WorkflowRuntime,
  lanePlan: LanePlan,
  policyReport: LaneVerificationPolicyReport,
  lanePlanAttempt: number
): Promise<void> {
  const phase = "lane_planner";
  const skill = input.skills.lane_planner;
  await input.store.writeJsonArtifact(`lane-plan-revision-${lanePlanAttempt}`, lanePlan);
  await input.telemetry.artifactWritten(phase, `lane-plan-revision-${lanePlanAttempt}.json`, {
    agent: skill.name,
    threadId: input.threads.lane_planner
  });
  await input.store.writeJsonArtifact(
    `lane-verification-policy-revision-${lanePlanAttempt}`,
    policyReport
  );
  await input.telemetry.artifactWritten(
    phase,
    `lane-verification-policy-revision-${lanePlanAttempt}.json`,
    {
      agent: skill.name,
      threadId: input.threads.lane_planner
    }
  );
  await input.store.writeJsonArtifact("lane-verification-policy", policyReport);
  await input.telemetry.artifactWritten(phase, "lane-verification-policy.json", {
    agent: skill.name,
    threadId: input.threads.lane_planner
  });
}

function emptyLaneVerificationPolicyReport(): LaneVerificationPolicyReport {
  return {
    ok: true,
    results: [],
    rejected_count: 0
  };
}

async function finishStoppedWorkstreamRun(
  input: WorkflowRuntime & {
    requirements: RequirementSpec;
    plan: ImplementationPlan;
    verification?: VerificationReport;
    review?: ReviewDecision;
    reason: string;
    status?: Extract<RunAgentLoopStatus, "stopped" | "max_iterations_reached">;
    resumePoint?: NonNullable<WorkflowState["resume_point"]>;
  }
): Promise<void> {
  const status = input.status ?? "stopped";
  const resumePoint = input.resumePoint ?? "lane";
  await updateState(input.store, {
    status,
    stop_reason: input.reason,
    resume_point: resumePoint
  });
  const diffSummary = [
    "## Workstream",
    "",
    input.reason,
    "",
    "No final integration patch was written because the run stopped before an approved integration."
  ].join("\n");
  const phase = "summarizer";
  const skill = input.skills.summarizer;
  await input.telemetry.workflowEvent({
    type: "stopped.handoff_written",
    phase: "summarizer",
    level: "warn",
    message: input.reason,
    attributes: { resume_point: resumePoint }
  });
  await input.telemetry.phaseStarted({
    phase,
    status: "summary_running",
    agent: skill.name,
    threadId: input.threads.summarizer
  });
  const generatedSummary = await writeWorkflowSummary({
    store: input.store,
    runner: input.runner,
    threadId: input.threads.summarizer,
    cwd: input.cwd,
    ...codexTurnPolicyFor(skill, input.cwd, input.config),
    skill,
    status,
    requirements: input.requirements,
    plan: input.plan,
    verification: input.verification,
    review: input.review,
    diffSummary
  });
  await prependWorkstreamStopHandoffSummary({
    store: input.store,
    status,
    reason: input.reason,
    generatedSummary
  });
  await input.telemetry.artifactWritten(phase, "summary.md", {
    agent: skill.name,
    threadId: input.threads.summarizer
  });
  await input.telemetry.phaseCompleted({
    phase,
    agent: skill.name,
    threadId: input.threads.summarizer
  });
  await input.telemetry.updateTerminalStatus(status);
  await input.telemetry.runCompleted(status);
}

function requiredLaneFailed(evaluation: LaneEvaluation): boolean {
  return evaluation.lanes.some((lane) => lane.status === "failed");
}

async function resetWorkstreamWorktreesForNextIteration(
  input: WorkflowRuntime,
  reason: string
): Promise<void> {
  const state = await input.store.readState<WorkflowState>();
  const repoRoot = state?.repo_root;
  if (!state || state.workflow_mode !== "workstream" || !repoRoot) {
    return;
  }
  const worktreePaths = collectWorkstreamChildWorktreePaths(state);
  let removed = 0;

  for (const worktreePath of worktreePaths) {
    if (path.resolve(worktreePath) === path.resolve(repoRoot)) {
      continue;
    }
    if (!(await pathExists(worktreePath))) {
      continue;
    }
    await input.worktreeManager.removeWorktree({
      repoRoot,
      worktreePath,
      worktreeRoot: state.worktree_root,
      force: true
    });
    removed += 1;
  }

  if (removed > 0) {
    await input.worktreeManager.pruneWorktrees({ repoRoot });
  }
  await updateState(input.store, {
    lanes: [],
    integration: {
      status: "not_started",
      attempts: 0
    },
    final_worktree_path: undefined,
    worktree_path: repoRoot
  });
  await input.telemetry.workflowEvent({
    type: "agent.activity",
    phase: "integrator",
    message: "Workstream worktrees reset for replanning",
    attributes: {
      reason,
      removed_worktrees: removed
    }
  });
}

function collectWorkstreamChildWorktreePaths(state: WorkflowState): string[] {
  const paths = [
    ...(state.lanes ?? []).map((lane) => lane.worktree_path),
    state.integration?.worktree_path,
    state.final_worktree_path
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  return [...new Set(paths.map((value) => path.resolve(value)))];
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function laneFailureReview(evaluation: LaneEvaluation): ReviewDecision {
  const failed = evaluation.lanes.filter((lane) => lane.status === "failed");
  const policyFailed = failed.filter((lane) =>
    lane.unresolved_concerns.some(isVerifierPolicyConcern)
  );
  const failedLaneIds = failed.map((lane) => lane.lane_id).join(", ");
  const summary =
    policyFailed.length > 0
      ? `Required workstream lane verification policy failed: ${policyFailed.map((lane) => lane.lane_id).join(", ")}`
      : `Required workstream lane failed: ${failedLaneIds}`;
  return {
    verdict: "stop",
    summary,
    subreview_effective_count: 0,
    subreviews: [],
    blockers: failed.flatMap((lane) =>
      (lane.unresolved_concerns.length > 0 ? lane.unresolved_concerns : [lane.summary]).map(
        (issue) => ({
          file: null,
          issue,
          required_fix: `Resolve ${lane.lane_id} before integration.`
        })
      )
    ),
    missing_tests: [],
    next_instructions_for_implementer: failed.map((lane) => lane.summary)
  };
}

function lanePlanInvalidReview(report: LaneVerificationPolicyReport): ReviewDecision {
  const rejected = report.results.filter((result) => result.action === "rejected");
  return {
    verdict: "stop",
    summary: "Lane plan invalid: unsupported lane verification commands",
    subreview_effective_count: 0,
    subreviews: [],
    blockers: rejected.map((result) => ({
      file: null,
      issue: `${result.lane_id} verification hint was rejected: ${result.original_command ?? result.hint}. Reason: ${result.reason}`,
      required_fix:
        "Replace it with a repo-native test/typecheck/lint command, a supported fixed-string file check intent, or move inspection to manual verification evidence."
    })),
    missing_tests: [],
    next_instructions_for_implementer: [
      "Repair lane verification_hints before starting implementation lanes."
    ]
  };
}

function isVerifierPolicyConcern(value: string): boolean {
  return (
    value.includes("Verifier policy rejected") ||
    value.includes("Rejected by verifier command policy")
  );
}

async function runImplementationPhase(
  input: WorkflowRuntime & {
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    executionPolicy: ExecutionPolicy;
    attempt: number;
    previousReview?: ReviewDecision;
  }
): Promise<ImplementationReport> {
  const phase = "implementer";
  const skill = input.skills.implementer;
  try {
    await input.telemetry.phaseStarted({
      phase,
      status: "implement_running",
      agent: skill.name,
      threadId: input.threads.implementer,
      attempt: input.attempt,
      message: `Implementation attempt ${input.attempt} started`
    });
    const implementation = await input.runner.runTurn<ImplementationReport>({
      threadId: input.threads.implementer,
      cwd: input.cwd,
      ...codexTurnPolicyFor(skill, input.cwd, input.config),
      input: buildImplementerPrompt({
        skill,
        requirements: input.requirements,
        research: input.research,
        plan: input.plan,
        executionPolicy: input.executionPolicy,
        attempt: input.attempt,
        previousReview: input.previousReview
      }),
      outputSchema: ImplementationReportSchema,
      model: input.config.model ?? undefined,
      phase,
      agent: skill.name,
      workflowAttempt: input.attempt
    });
    await input.store.writeJsonArtifact(`implementation-${input.attempt}`, implementation);
    await input.telemetry.artifactWritten(phase, `implementation-${input.attempt}.json`, {
      agent: skill.name,
      threadId: input.threads.implementer,
      attempt: input.attempt
    });
    await input.telemetry.phaseCompleted({
      phase,
      agent: skill.name,
      threadId: input.threads.implementer,
      attempt: input.attempt
    });
    return implementation;
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: skill.name,
      threadId: input.threads.implementer,
      attempt: input.attempt,
      error
    });
    throw error;
  }
}

async function runVerificationPhase(
  input: WorkflowRuntime & {
    verifier: typeof runDefaultVerifier;
    cliTests: string[];
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    attempt: number;
  }
): Promise<VerificationReport> {
  const phase = "verifier";
  try {
    await input.telemetry.phaseStarted({
      phase,
      status: "verify_running",
      agent: input.skills.verifier.name,
      attempt: input.attempt,
      message: `Verification attempt ${input.attempt} started`
    });
    const verification = await input.verifier({
      cwd: input.cwd,
      cliCommands: input.cliTests,
      plan: input.plan,
      requirements: input.requirements,
      research: input.research,
      config: input.config,
      telemetry: input.telemetry,
      attempt: input.attempt
    });
    await input.store.writeJsonArtifact(`verification-${input.attempt}`, verification);
    await input.telemetry.artifactWritten(phase, `verification-${input.attempt}.json`, {
      agent: input.skills.verifier.name,
      attempt: input.attempt
    });
    await input.telemetry.phaseCompleted({
      phase,
      agent: input.skills.verifier.name,
      attempt: input.attempt
    });
    return verification;
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: input.skills.verifier.name,
      attempt: input.attempt,
      error
    });
    throw error;
  }
}

async function writeDeterministicRiskStopReview(
  input: WorkflowRuntime & {
    verification: VerificationReport;
    attempt: number;
  }
): Promise<ReviewDecision> {
  const review = deterministicRiskStopDecision(input.verification);
  await input.store.writeJsonArtifact(`review-${input.attempt}`, review);
  await input.telemetry.artifactWritten("reviewer", `review-${input.attempt}.json`, {
    agent: input.skills.verifier.name,
    attempt: input.attempt
  });
  return review;
}

function deterministicRiskStopDecision(verification: VerificationReport): ReviewDecision {
  const blockingFindings = (verification.risk_findings ?? []).filter((finding) => finding.blocking);
  const blockingFlags = verification.blocking_risk_flags ?? [];
  const blockers =
    blockingFindings.length > 0
      ? blockingFindings.map((finding) => ({
          file: finding.path,
          issue: finding.reason,
          required_fix: "Review this change manually or adjust risk policy config intentionally."
        }))
      : blockingFlags.map((flag) => ({
          file: null,
          issue: `Verifier blocked risk flag: ${flag}`,
          required_fix: "Review this change manually or adjust risk policy config intentionally."
        }));

  return {
    verdict: "stop",
    summary: `Verifier blocked the run: ${blockingFlags.join(", ")}`,
    subreview_effective_count: 0,
    subreviews: [],
    blockers,
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

function assertWorkstreamWorktreeCompatibility(
  config: AgentLoopConfig,
  options: { dryRun: boolean }
): void {
  if (options.dryRun) {
    return;
  }
  if (!config.use_worktree && config.implementation.lane_count > 1) {
    throw new Error(
      "Workstream mode requires use_worktree: true when implementation.lane_count > 1; " +
        "set implementation.lane_count: 1 for --no-worktree compatibility."
    );
  }
}

function isWorkstreamMode(config: AgentLoopConfig): boolean {
  return config.implementation.lane_count > 1;
}

async function prepareWorkstreamRoot(input: {
  config: AgentLoopConfig;
  runId: string;
  baseBranch?: string;
  store: ArtifactStore;
  worktreeManager: WorktreeManager;
}): Promise<{
  repoRoot: string;
  path: string;
  created: boolean;
  baseRef: string;
}> {
  const repoRoot = await input.worktreeManager.detectRepoRoot(input.config.repoPath);
  const worktreeRoot = path.isAbsolute(input.config.paths.worktree_root)
    ? input.config.paths.worktree_root
    : path.resolve(repoRoot, input.config.paths.worktree_root);
  const baseRef = input.baseBranch ?? "HEAD";
  await input.store.updateState<WorkflowState>({
    repo_root: repoRoot,
    worktree_root: worktreeRoot,
    worktree_path: repoRoot,
    worktree_created: false,
    worktree_base_ref: baseRef,
    workflow_mode: "workstream",
    lane_count: input.config.implementation.lane_count,
    integration: {
      status: "not_started",
      attempts: 0
    },
    updated_at: new Date().toISOString()
  });
  return {
    repoRoot,
    path: repoRoot,
    created: false,
    baseRef
  };
}

async function runReviewPhase(
  input: WorkflowRuntime & {
    requirements: RequirementSpec;
    research: ResearchBrief;
    plan: ImplementationPlan;
    implementation: ImplementationReport;
    verification: VerificationReport;
    attempt: number;
  }
): Promise<ReviewDecision> {
  const phase = "reviewer";
  const skill = input.skills.reviewer;
  try {
    await input.telemetry.phaseStarted({
      phase,
      status: "review_running",
      agent: skill.name,
      threadId: input.threads.reviewer,
      attempt: input.attempt,
      message: `Review attempt ${input.attempt} started`
    });
    const rawReview = await input.runner.startReview({
      threadId: input.threads.implementer,
      delivery: "detached",
      target: {
        type: "uncommittedChanges"
      }
    });
    const diffSummary = await getDiffSummary(input.cwd, {
      maxDiffLines: input.config.limits.max_diff_lines
    });
    const review = await input.runner.runTurn<ReviewDecision>({
      threadId: input.threads.reviewer,
      cwd: input.cwd,
      ...codexTurnPolicyFor(skill, input.cwd, input.config),
      input: buildReviewNormalizerPrompt({
        skill,
        requirements: input.requirements,
        research: input.research,
        plan: input.plan,
        implementation: input.implementation,
        verification: input.verification,
        rawReview,
        diffSummary,
        attempt: input.attempt,
        reviewSubagentCount: input.config.review.subagent_count,
        reviewMaxSubagentCount: input.config.review.max_subagent_count,
        context: "sequential"
      }),
      outputSchema: ReviewDecisionSchema,
      model: input.config.model ?? undefined,
      phase,
      agent: skill.name,
      workflowAttempt: input.attempt
    });
    await input.store.writeJsonArtifact(`review-${input.attempt}`, review);
    await input.telemetry.artifactWritten(phase, `review-${input.attempt}.json`, {
      agent: skill.name,
      threadId: input.threads.reviewer,
      attempt: input.attempt
    });
    await input.telemetry.phaseCompleted({
      phase,
      agent: skill.name,
      threadId: input.threads.reviewer,
      attempt: input.attempt
    });
    return review;
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: skill.name,
      threadId: input.threads.reviewer,
      attempt: input.attempt,
      error
    });
    throw error;
  }
}

async function runRequirementsPhase(input: {
  runner: CodexRunner;
  store: ArtifactStore;
  config: AgentLoopConfig;
  cwd: string;
  threads: PhaseThreads;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  telemetry: RunTelemetry;
  normalizedInput: NormalizedWorkflowInput;
  cliTests: string[];
}): Promise<RequirementSpec> {
  const phase = "requirements";
  const skill = input.skills.requirements;
  try {
    await input.telemetry.phaseStarted({
      phase,
      status: "requirements_running",
      agent: skill.name,
      threadId: input.threads.requirements
    });
    const requirements = await input.runner.runTurn<RequirementSpec>({
      threadId: input.threads.requirements,
      cwd: input.cwd,
      ...codexTurnPolicyFor(skill, input.cwd, input.config),
      input: buildRequirementsPrompt({
        skill,
        normalizedInput: input.normalizedInput,
        cliTests: input.cliTests,
        configTests: input.config.tests.default_commands
      }),
      outputSchema: RequirementSpecSchema,
      model: input.config.model ?? undefined,
      phase,
      agent: skill.name
    });
    await input.store.writeJsonArtifact("requirements", requirements);
    await input.telemetry.artifactWritten(phase, "requirements.json", {
      agent: skill.name,
      threadId: input.threads.requirements
    });
    await input.telemetry.phaseCompleted({
      phase,
      status: "requirements_ready",
      agent: skill.name,
      threadId: input.threads.requirements
    });
    return requirements;
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: skill.name,
      threadId: input.threads.requirements,
      error
    });
    throw error;
  }
}

async function runResearcherPhase(input: {
  runner: CodexRunner;
  store: ArtifactStore;
  config: AgentLoopConfig;
  cwd: string;
  threadId: string;
  skill: ResolvedPhaseSkill;
  telemetry: RunTelemetry;
  requirements: RequirementSpec;
  reason?: string;
}): Promise<ResearchBrief> {
  const phase = "researcher";
  try {
    await input.telemetry.phaseStarted({
      phase,
      status: "research_running",
      agent: input.skill.name,
      threadId: input.threadId,
      attributes: {
        rerun_reason: input.reason ?? null
      }
    });
    const research = await input.runner.runTurn<ResearchBrief>({
      threadId: input.threadId,
      cwd: input.cwd,
      ...codexTurnPolicyFor(input.skill, input.cwd, input.config),
      input: buildResearcherPrompt({
        skill: input.skill,
        requirements: input.requirements,
        previousReason: input.reason,
        researchSubagentCount: input.config.research.subagent_count,
        researchMaxSubagentCount: input.config.research.max_subagent_count
      }),
      outputSchema: ResearchBriefSchema,
      model: input.config.model ?? undefined,
      phase,
      agent: input.skill.name
    });
    await input.store.writeJsonArtifact("research", research);
    await input.telemetry.artifactWritten(phase, "research.json", {
      agent: input.skill.name,
      threadId: input.threadId
    });
    await input.telemetry.phaseCompleted({
      phase,
      status: "research_ready",
      agent: input.skill.name,
      threadId: input.threadId
    });
    return research;
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: input.skill.name,
      threadId: input.threadId,
      error
    });
    throw error;
  }
}

async function runPlannerGateUntilReady(input: {
  runner: CodexRunner;
  store: ArtifactStore;
  config: AgentLoopConfig;
  cwd: string;
  threads: PhaseThreads;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  telemetry: RunTelemetry;
  requirements: RequirementSpec;
  research: ResearchBrief;
  previousPlan?: ImplementationPlan;
  previousPlanReview?: PlanReviewDecision;
  previousReview?: ReviewDecision;
}): Promise<PlanGateResult> {
  let previousPlan = input.previousPlan;
  let previousPlanReview = input.previousPlanReview;

  for (let planAttempt = 1; planAttempt <= input.config.max_plan_revisions; planAttempt += 1) {
    const suffix = planAttempt === 1 ? "initial" : `revision-${planAttempt - 1}`;
    await updateState(input.store, { plan_attempt: planAttempt });
    const plannerSkill = input.skills.planner;
    const plannerPhase = "planner";
    let plan: ImplementationPlan;
    try {
      await input.telemetry.phaseStarted({
        phase: plannerPhase,
        status: "plan_running",
        agent: plannerSkill.name,
        threadId: input.threads.planner,
        planAttempt
      });
      plan = await input.runner.runTurn<ImplementationPlan>({
        threadId: input.threads.planner,
        cwd: input.cwd,
        ...codexTurnPolicyFor(plannerSkill, input.cwd, input.config),
        input: buildPlannerPrompt({
          skill: plannerSkill,
          requirements: input.requirements,
          research: input.research,
          previousPlan,
          previousPlanReview,
          previousReview: input.previousReview
        }),
        outputSchema: plannerSkill.outputSchema,
        model: input.config.model ?? undefined,
        phase: plannerPhase,
        agent: plannerSkill.name,
        planAttempt
      });
      await input.store.writeJsonArtifact("plan", plan);
      await input.telemetry.artifactWritten(plannerPhase, "plan.json", {
        agent: plannerSkill.name,
        threadId: input.threads.planner,
        planAttempt
      });
      await input.store.writePlanMarkdown(plan.markdown);
      await input.telemetry.artifactWritten(plannerPhase, "plan.md", {
        agent: plannerSkill.name,
        threadId: input.threads.planner,
        planAttempt
      });
      if (suffix !== "initial") {
        await input.store.writeJsonArtifact(`plan-${suffix}`, plan);
        await input.telemetry.artifactWritten(plannerPhase, `plan-${suffix}.json`, {
          agent: plannerSkill.name,
          threadId: input.threads.planner,
          planAttempt
        });
        await input.store.writePlanMarkdown(
          plan.markdown,
          suffix.replace(/^revision-/, "revision-")
        );
        await input.telemetry.artifactWritten(
          plannerPhase,
          `plan-${suffix.replace(/^revision-/, "revision-")}.md`,
          {
            agent: plannerSkill.name,
            threadId: input.threads.planner,
            planAttempt
          }
        );
      }
      await input.telemetry.phaseCompleted({
        phase: plannerPhase,
        agent: plannerSkill.name,
        threadId: input.threads.planner,
        planAttempt
      });
    } catch (error) {
      await input.telemetry.phaseFailed({
        phase: plannerPhase,
        agent: plannerSkill.name,
        threadId: input.threads.planner,
        planAttempt,
        error
      });
      throw error;
    }

    const executionPolicy = createExecutionPolicy(plan);
    await persistExecutionPolicy(input.store, executionPolicy, suffix);
    await input.telemetry.artifactWritten("planner", `execution-policy-${suffix}.json`, {
      agent: plannerSkill.name,
      threadId: input.threads.planner,
      planAttempt
    });

    const gatePhase = "plan_reviewer";
    const gateSkill = input.skills.plan_reviewer;
    let planReview: PlanReviewDecision;
    try {
      await input.telemetry.phaseStarted({
        phase: gatePhase,
        status: "plan_gate_running",
        agent: gateSkill.name,
        threadId: input.threads.plan_reviewer,
        planAttempt
      });
      const deterministicReview = deterministicPlanVerificationReview(
        await evaluatePlanVerificationPolicy({
          cwd: input.cwd,
          plan
        })
      );
      planReview =
        deterministicReview ??
        (await input.runner.runTurn<PlanReviewDecision>({
          threadId: input.threads.plan_reviewer,
          cwd: input.cwd,
          ...codexTurnPolicyFor(gateSkill, input.cwd, input.config),
          input: buildPlanGatePrompt({
            skill: gateSkill,
            requirements: input.requirements,
            research: input.research,
            plan
          }),
          outputSchema: PlanReviewDecisionSchema,
          model: input.config.model ?? undefined,
          phase: gatePhase,
          agent: gateSkill.name,
          planAttempt
        }));
      await input.store.writeJsonArtifact(`plan-review-${suffix}`, planReview);
      await input.telemetry.artifactWritten(gatePhase, `plan-review-${suffix}.json`, {
        agent: gateSkill.name,
        threadId: input.threads.plan_reviewer,
        planAttempt
      });
    } catch (error) {
      await input.telemetry.phaseFailed({
        phase: gatePhase,
        agent: gateSkill.name,
        threadId: input.threads.plan_reviewer,
        planAttempt,
        error
      });
      throw error;
    }

    const nextAction = decideAfterPlanGate(planReview);
    await input.telemetry.decisionMade(gatePhase, nextAction, {
      agent: gateSkill.name,
      threadId: input.threads.plan_reviewer,
      planAttempt,
      summary: planReview.summary
    });
    if (nextAction === "implement") {
      await input.telemetry.phaseCompleted({
        phase: gatePhase,
        status: "plan_ready",
        agent: gateSkill.name,
        threadId: input.threads.plan_reviewer,
        planAttempt,
        attributes: {
          next_action: nextAction
        }
      });
      return {
        status: "approved",
        plan,
        planReview,
        executionPolicy
      };
    }
    if (nextAction === "research") {
      await input.telemetry.phaseCompleted({
        phase: gatePhase,
        agent: gateSkill.name,
        threadId: input.threads.plan_reviewer,
        planAttempt,
        attributes: {
          next_action: nextAction
        }
      });
      return {
        status: "needs_research",
        plan,
        planReview
      };
    }
    if (nextAction === "stop") {
      await input.telemetry.phaseCompleted({
        phase: gatePhase,
        agent: gateSkill.name,
        threadId: input.threads.plan_reviewer,
        planAttempt,
        attributes: {
          next_action: nextAction
        }
      });
      return {
        status: "stopped",
        plan,
        planReview
      };
    }

    previousPlan = plan;
    previousPlanReview = planReview;
    await input.telemetry.phaseCompleted({
      phase: gatePhase,
      agent: gateSkill.name,
      threadId: input.threads.plan_reviewer,
      planAttempt,
      attributes: {
        next_action: nextAction
      }
    });
  }

  return {
    status: "max_plan_revisions_reached",
    plan: previousPlan,
    planReview: previousPlanReview
  };
}

async function finishRun(input: {
  status: RunAgentLoopStatus;
  store: ArtifactStore;
  runner: CodexRunner;
  cwd: string;
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>;
  threads: PhaseThreads;
  config: AgentLoopConfig;
  telemetry: RunTelemetry;
  requirements: RequirementSpec;
  plan: ImplementationPlan;
  verification?: VerificationReport;
  review?: ReviewDecision;
}): Promise<void> {
  await writeGitFinalPatch(input.cwd, input.store.paths.finalPatchFile);
  const diffSummary = await getDiffSummary(input.cwd, {
    maxDiffLines: input.config.limits.max_diff_lines
  });
  const commit = await maybeAutoCommit(input);
  const phase = "summarizer";
  const skill = input.skills.summarizer;
  try {
    await input.telemetry.phaseStarted({
      phase,
      status: "summary_running",
      agent: skill.name,
      threadId: input.threads.summarizer
    });
    const generatedSummary = await writeWorkflowSummary({
      store: input.store,
      runner: input.runner,
      threadId: input.threads.summarizer,
      cwd: input.cwd,
      ...codexTurnPolicyFor(skill, input.cwd, input.config),
      skill,
      status: input.status,
      requirements: input.requirements,
      plan: input.plan,
      verification: input.verification,
      review: input.review,
      diffSummary,
      commit: commit
        ? {
            sha: commit.sha,
            message: commit.message
          }
        : undefined
    });
    await prependWorkstreamStopHandoffSummary({
      store: input.store,
      status: input.status,
      reason: input.review?.summary,
      generatedSummary
    });
    await input.telemetry.artifactWritten(phase, "summary.md", {
      agent: skill.name,
      threadId: input.threads.summarizer
    });
    await input.telemetry.phaseCompleted({
      phase,
      agent: skill.name,
      threadId: input.threads.summarizer
    });
  } catch (error) {
    await input.telemetry.phaseFailed({
      phase,
      agent: skill.name,
      threadId: input.threads.summarizer,
      error
    });
    throw error;
  }
  await input.telemetry.updateTerminalStatus(input.status);
  await input.telemetry.runCompleted(input.status);
}

async function prependWorkstreamStopHandoffSummary(input: {
  store: ArtifactStore;
  status: RunAgentLoopStatus;
  reason?: string;
  generatedSummary: string;
}): Promise<void> {
  if (input.status !== "stopped" && input.status !== "max_iterations_reached") {
    return;
  }
  const state = await input.store.readState<WorkflowState>();
  if (state?.workflow_mode !== "workstream") {
    return;
  }
  const handoff = buildWorkstreamStopHandoffSummary({
    state,
    reason: input.reason ?? state.stop_reason ?? "Workstream run stopped before completion."
  });
  const generated = input.generatedSummary.trim();
  const combined = generated.length > 0 ? `${handoff}\n\n${generated}\n` : `${handoff}\n`;
  await input.store.writeSummary(combined);
}

function buildWorkstreamStopHandoffSummary(input: {
  state: WorkflowState;
  reason: string;
}): string {
  const lanes = input.state.lanes ?? [];
  const laneStatusLines =
    lanes.length > 0
      ? lanes.map((lane) => `- ${lane.lane_id}: ${lane.status} attempts=${lane.attempts}`)
      : ["- none recorded"];
  const laneArtifactLines =
    lanes.length > 0
      ? lanes.flatMap((lane) => [
          `- artifacts/lanes/${lane.lane_id}/state.json`,
          `- artifacts/lanes/${lane.lane_id}/review.json`,
          `- artifacts/lanes/${lane.lane_id}/patch.diff`
        ])
      : [];
  const resumePoint = input.state.resume_point ?? "lane";
  const recommendedAction =
    resumePoint === "lane_plan"
      ? "Inspect lane-verification-policy*.json and lane-plan-revision-*.json, repair lane verification hints, then resume the run."
      : resumePoint === "integration"
        ? "Inspect integration.json and review-final.json, resolve conflicts or verifier blockers, then resume the run."
        : "Inspect the failed lane artifacts, adjust inputs or code as needed, then resume the run.";

  return [
    "# Workstream Stop Handoff",
    "",
    "## Stop reason",
    input.reason,
    "",
    "## Lane status",
    ...laneStatusLines,
    "",
    "## Useful artifacts",
    "- artifacts/lane-plan.json",
    "- artifacts/lane-verification-policy.json if lane planning completed",
    "- artifacts/lane-plan-revision-*.json if lane planning needed repair",
    "- artifacts/lane-evaluation.json",
    "- artifacts/integration.json if integration started",
    "- artifacts/verification-final.json if final verification started",
    "- artifacts/review-final.json if final review started",
    ...laneArtifactLines,
    "",
    "## Resume expectation",
    `Resume point: ${resumePoint}. The run keeps lane and integration worktrees recorded in state.json for inspection and resume.`,
    "",
    "## Recommended next action",
    recommendedAction
  ].join("\n");
}

async function maybeAutoCommit(input: {
  status: RunAgentLoopStatus;
  store: ArtifactStore;
  cwd: string;
  config: AgentLoopConfig;
  requirements: RequirementSpec;
  plan: ImplementationPlan;
}): Promise<CreateCommitResult | null> {
  if (input.status !== "done" || !input.config.auto_commit) {
    return null;
  }

  if (!(await hasChanges(input.cwd))) {
    return null;
  }

  const commit = await createCommit({
    cwd: input.cwd,
    message: defaultCommitMessage(input.requirements, input.plan)
  });
  await updateState(input.store, {
    commit_sha: commit.sha,
    commit_message: commit.message
  });
  return commit;
}

function deterministicPlanVerificationReview(
  results: PlanVerificationPolicyResult[]
): PlanReviewDecision | null {
  const rejected = results.filter((result) => result.action === "rejected");
  if (rejected.length === 0) {
    return null;
  }

  return {
    verdict: "revise",
    summary: "Plan automated verification contains unsupported verifier commands.",
    findings: rejected.map((result) => ({
      severity: "major",
      issue: `Automated verification command in ${result.phase_id} (${result.phase_title}) was rejected: ${result.command}. Reason: ${result.reason}`,
      required_change:
        "Replace it with a repo-native test/typecheck/lint command, a supported fixed-string file check, or move the inspection to manual_verification."
    })),
    next_action: "revise_plan"
  };
}

function defaultCommitMessage(requirements: RequirementSpec, plan: ImplementationPlan): string {
  return requirements.title || plan.title || "Agent loop changes";
}

async function finishPlanGateStop(
  result: PlanGateResult,
  store: ArtifactStore,
  telemetry: RunTelemetry
): Promise<RunAgentLoopResult> {
  const status =
    result.status === "max_plan_revisions_reached" ? "max_plan_revisions_reached" : "stopped";
  await telemetry.updateTerminalStatus(status);
  await telemetry.runCompleted(status);
  return {
    status,
    runDir: store.paths.runDir
  };
}

async function startPhaseThreads(
  runner: CodexRunner,
  cwd: string,
  telemetry: RunTelemetry,
  skills: Record<WorkflowPhase, ResolvedPhaseSkill>
): Promise<PhaseThreads> {
  const threadPhases: Array<Exclude<WorkflowPhase, "verifier">> = [
    "requirements",
    "researcher",
    "planner",
    "plan_reviewer",
    "lane_planner",
    "implementer",
    "integrator",
    "reviewer",
    "summarizer"
  ];
  const entries = await Promise.all(
    threadPhases.map(async (phase) => {
      const thread = await runner.startThread({
        cwd,
        name: phase
      });
      await telemetry.threadStarted(phase, thread.id, skills[phase]);
      return [phase, thread.id] as const;
    })
  );

  return Object.fromEntries(entries) as PhaseThreads;
}

async function emitYoloModeWarning(
  telemetry: RunTelemetry,
  config: AgentLoopConfig
): Promise<void> {
  if (config.mode !== "yolo") {
    return;
  }

  await telemetry.workflowEvent({
    type: "yolo_mode.enabled",
    level: "warn",
    message: YOLO_MODE_WARNING_MESSAGE,
    attributes: {
      agent_loop_mode: "yolo",
      sandbox_policy: "dangerFullAccess",
      approval_policy: "never"
    }
  });
}

async function createWorkflowRuntime(input: {
  store: ArtifactStore;
  config: AgentLoopConfig;
  cwd: string;
  telemetry: RunTelemetry;
  dependencies: RunAgentLoopDependencies;
  repoRoot: string;
  worktreeManager: WorktreeManager;
  baseBranch?: string;
}): Promise<WorkflowRuntime> {
  const registry = new PhaseSkillRegistry({
    skills: input.config.skills,
    sandbox: input.config.sandbox
  });
  const skills = await registry.resolveAll();
  const client =
    input.dependencies.client ?? (await createDefaultClient(input.config, input.store));
  const runner =
    input.dependencies.runner ??
    new CodexRunner({
      client,
      defaultTurnTimeoutMs: input.config.app_server.turn_timeout_ms,
      eventSink: (event) => input.telemetry.codexEvent(event)
    });
  await initializeClient(client);
  const threads = await startPhaseThreads(runner, input.cwd, input.telemetry, skills);

  return {
    store: input.store,
    config: input.config,
    cwd: input.cwd,
    client,
    runner,
    threads,
    skills,
    telemetry: input.telemetry,
    repoRoot: input.repoRoot,
    worktreeManager: input.worktreeManager,
    baseBranch: input.baseBranch
  };
}

async function createDefaultClient(
  config: AgentLoopConfig,
  store: ArtifactStore
): Promise<CodexAppServerClient> {
  const eventSink = config.logging.debug_protocol
    ? (event: unknown) => store.appendProtocolEvent(event)
    : undefined;

  if (config.app_server.fake_script) {
    return loadFakeAppServerClientFromScript(config.app_server.fake_script, { eventSink });
  }

  return new AppServerClient({
    requestTimeoutMs: config.app_server.request_timeout_ms,
    eventSink
  });
}

async function updateState(store: ArtifactStore, partial: Partial<WorkflowState>): Promise<void> {
  await store.updateState<WorkflowState>({
    ...partial,
    updated_at: new Date().toISOString()
  });
}

async function initializeClient(client: CodexAppServerClient): Promise<void> {
  const maybeClient = client as InitializableClient;
  if (typeof maybeClient.initialize === "function") {
    await maybeClient.initialize();
  }
}

async function shutdownClient(client: CodexAppServerClient): Promise<void> {
  const maybeClient = client as InitializableClient;
  if (typeof maybeClient.shutdown === "function") {
    await maybeClient.shutdown();
  }
  if (typeof maybeClient.flushEvents === "function") {
    await maybeClient.flushEvents();
  }
}

class WorkflowCompletedError extends Error {
  readonly result: RunAgentLoopResult;

  constructor(result: RunAgentLoopResult) {
    super(`Workflow completed early with status ${result.status}`);
    this.result = result;
  }
}

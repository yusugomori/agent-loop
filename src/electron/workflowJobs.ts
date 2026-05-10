import path from "node:path";
import type { AgentLoopSinkRegistration } from "../observability/logger.js";
import type { InProcessRunEventHub } from "../observe/index.js";
import {
  type ResumeAgentLoopInput,
  type RunAgentLoopDependencies,
  type RunAgentLoopInput,
  type RunAgentLoopResult,
  resumeAgentLoop,
  runAgentLoop
} from "../workflow/runWorkflow.js";

export type WorkflowJobKind = "run" | "resume";

export type WorkflowJobRecord = {
  id: string;
  kind: WorkflowJobKind;
  target: string;
  startedAt: string;
};

export type ElectronWorkflowJobsOptions = {
  liveEventHub: InProcessRunEventHub;
  runWorkflow?: (
    input: RunAgentLoopInput,
    dependencies?: RunAgentLoopDependencies
  ) => Promise<RunAgentLoopResult>;
  resumeWorkflow?: (
    input: ResumeAgentLoopInput,
    dependencies?: RunAgentLoopDependencies
  ) => Promise<RunAgentLoopResult>;
};

export class ElectronWorkflowJobs {
  private readonly activeJobs = new Map<string, WorkflowJobRecord>();
  private readonly runWorkflow: NonNullable<ElectronWorkflowJobsOptions["runWorkflow"]>;
  private readonly resumeWorkflow: NonNullable<ElectronWorkflowJobsOptions["resumeWorkflow"]>;

  constructor(private readonly options: ElectronWorkflowJobsOptions) {
    this.runWorkflow = options.runWorkflow ?? runAgentLoop;
    this.resumeWorkflow = options.resumeWorkflow ?? resumeAgentLoop;
  }

  async startRun(input: RunAgentLoopInput): Promise<RunAgentLoopResult> {
    validateNewRunInput(input);
    const workflowInput = normalizeElectronRunInput(input);
    return this.runWithDuplicateGuard({
      kind: "run",
      key: `run:${normalizePath(input.repo)}`,
      target: input.repo,
      execute: () => this.runWorkflow(workflowInput, this.dependencies())
    });
  }

  async resumeRun(input: ResumeAgentLoopInput): Promise<RunAgentLoopResult> {
    return this.runWithDuplicateGuard({
      kind: "resume",
      key: `resume:${input.repo ? normalizePath(input.repo) : "."}:${normalizePath(input.run)}`,
      target: input.run,
      execute: () => this.resumeWorkflow(input, this.dependencies())
    });
  }

  activeJobCount(): number {
    return this.activeJobs.size;
  }

  getActiveJobs(): WorkflowJobRecord[] {
    return [...this.activeJobs.values()];
  }

  private async runWithDuplicateGuard(input: {
    kind: WorkflowJobKind;
    key: string;
    target: string;
    execute(): Promise<RunAgentLoopResult>;
  }): Promise<RunAgentLoopResult> {
    const existing = this.activeJobs.get(input.key);
    if (existing) {
      throw new Error(`${humanJobKind(input.kind)} already running for ${existing.target}`);
    }

    this.activeJobs.set(input.key, {
      id: input.key,
      kind: input.kind,
      target: input.target,
      startedAt: new Date().toISOString()
    });

    try {
      return await input.execute();
    } finally {
      this.activeJobs.delete(input.key);
    }
  }

  private dependencies(): RunAgentLoopDependencies {
    return {
      eventSinks: [
        {
          sink: this.options.liveEventHub,
          level: "trace"
        }
      ] satisfies AgentLoopSinkRegistration[]
    };
  }
}

export function validateNewRunInput(input: RunAgentLoopInput): void {
  const hasTask = typeof input.task === "string" && input.task.trim().length > 0;
  const hasRequirements =
    typeof input.requirements === "string" && input.requirements.trim().length > 0;

  if (hasTask === hasRequirements) {
    throw new Error("Exactly one of task text or requirements file is required.");
  }

  assertPositiveInteger(input.maxIterations, "Max iterations");
  assertPositiveInteger(input.maxPlanRevisions, "Max plan revisions");
}

export function normalizeElectronRunInput(input: RunAgentLoopInput): RunAgentLoopInput {
  if (input.dryRun || input.useWorktree) {
    return input;
  }

  return {
    ...input,
    implementationLaneCount: 1
  };
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
}

function normalizePath(value: string): string {
  return path.resolve(process.cwd(), value);
}

function humanJobKind(kind: WorkflowJobKind): string {
  return kind === "run" ? "Run" : "Resume";
}

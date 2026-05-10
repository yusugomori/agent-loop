import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { CodexRunnerEvent } from "../codex/CodexRunner.js";
import type { AgentLoopConfig } from "../config.js";
import type { ResolvedPhaseSkill, WorkflowPhase } from "../skills/PhaseSkillRegistry.js";
import type { WorkflowState, WorkflowStatus } from "../workflow/state.js";
import type { AgentLoopEvent, AgentLoopEventAttribute } from "./events.js";
import { eventAttributes } from "./events.js";
import type { AgentLoopSinkRegistration } from "./logger.js";
import { AgentLoopLogger } from "./logger.js";
import { createOtelEventSink } from "./otel.js";
import { createOtelConsoleEventSink } from "./otelConsole.js";
import { sanitizeAttributes, sanitizeText } from "./redaction.js";
import { ConsoleEventSink, JsonConsoleEventSink, JsonlFileEventSink } from "./sinks.js";

export type PhaseStartOptions = {
  phase: WorkflowPhase;
  status: WorkflowStatus;
  agent?: string;
  threadId?: string;
  attempt?: number;
  planAttempt?: number;
  message?: string;
  attributes?: Record<string, AgentLoopEventAttribute | undefined>;
};

export type PhaseCompleteOptions = Omit<PhaseStartOptions, "status"> & {
  status?: WorkflowStatus;
};

export type RunTelemetryOptions = {
  store: ArtifactStore;
  config: AgentLoopConfig;
  runId: string;
  now?: () => Date;
  heartbeatIntervalMs?: number | null;
  extraSinks?: AgentLoopSinkRegistration[];
};

export async function createRunTelemetry(options: RunTelemetryOptions): Promise<RunTelemetry> {
  const prettyConsoleEnabled =
    options.config.logging.level !== "silent" && options.config.logging.format === "pretty";
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs === undefined
      ? prettyConsoleEnabled
        ? 30000
        : null
      : options.heartbeatIntervalMs;
  const sinks: AgentLoopSinkRegistration[] = [
    {
      sink: new JsonlFileEventSink(options.store),
      level: "trace"
    }
  ];

  if (options.extraSinks) {
    sinks.push(...options.extraSinks);
  }

  if (options.config.logging.level !== "silent") {
    sinks.push({
      sink:
        options.config.logging.format === "json"
          ? new JsonConsoleEventSink()
          : new ConsoleEventSink({
              detail:
                options.config.logging.level === "debug" ||
                options.config.logging.level === "trace",
              isTty: process.stderr.isTTY === true,
              env: process.env,
              color: "auto",
              live: "auto"
            }),
      level: options.config.logging.level
    });
  }

  const otelSink = await createOtelEventSink(options.config);
  if (otelSink) {
    sinks.push({
      sink: otelSink,
      level: "trace"
    });
  }
  const otelConsoleSink = createOtelConsoleEventSink(options.config);
  if (otelConsoleSink) {
    sinks.push({
      sink: otelConsoleSink,
      level: "trace"
    });
  }

  return new RunTelemetry({
    store: options.store,
    logger: new AgentLoopLogger(sinks),
    runId: options.runId,
    redact: options.config.logging.redact,
    now: options.now,
    heartbeatIntervalMs
  });
}

export class RunTelemetry {
  private readonly phaseStartedAt = new Map<string, number>();
  private activePhase: ActivePhaseContext | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatInFlight = false;

  constructor(
    private readonly options: {
      store: ArtifactStore;
      logger: AgentLoopLogger;
      runId: string;
      redact: boolean;
      now?: () => Date;
      heartbeatIntervalMs?: number | null;
    }
  ) {}

  get runId(): string {
    return this.options.runId;
  }

  async runStarted(
    attributes: Record<string, AgentLoopEventAttribute | undefined> = {}
  ): Promise<void> {
    await this.emit({
      level: "info",
      type: "run.started",
      message: "Run started",
      attributes
    });
  }

  async runCompleted(
    status: string,
    attributes: Record<string, AgentLoopEventAttribute | undefined> = {}
  ): Promise<void> {
    this.stopHeartbeat();
    await this.emit({
      level: "info",
      type: "run.completed",
      message: `Run completed with status ${status}`,
      attributes: { status, ...attributes }
    });
  }

  async runFailed(error: unknown): Promise<void> {
    this.stopHeartbeat();
    await this.emit({
      level: "error",
      type: "run.failed",
      message: error instanceof Error ? sanitizeText(error.message) : sanitizeText(String(error))
    });
  }

  async threadStarted(
    phase: WorkflowPhase,
    threadId: string,
    skill?: ResolvedPhaseSkill
  ): Promise<void> {
    await this.emit({
      level: "debug",
      type: "agent.thread.started",
      phase,
      agent: skill?.name,
      thread_id: threadId,
      message: `Thread started for ${phase}`
    });
  }

  async phaseStarted(options: PhaseStartOptions): Promise<void> {
    const timestamp = this.timestamp();
    const startedAtMs = this.nowMs();
    this.phaseStartedAt.set(phaseKey(options), startedAtMs);
    await this.updateState({
      status: options.status,
      current_phase: options.phase,
      current_agent: options.agent,
      current_activity: options.message ?? `${options.phase} running`,
      current_thread_id: options.threadId,
      current_turn_id: undefined,
      current_phase_started_at: timestamp
    });
    await this.emit({
      timestamp,
      level: "info",
      type: "phase.started",
      phase: options.phase,
      agent: options.agent,
      thread_id: options.threadId,
      attempt: options.attempt,
      plan_attempt: options.planAttempt,
      message: options.message ?? `${options.phase} started`,
      attributes: options.attributes
    });
    this.startHeartbeat(options, startedAtMs);
  }

  async phaseCompleted(options: PhaseCompleteOptions): Promise<void> {
    const duration = this.duration(options);
    this.stopHeartbeat(options);
    if (options.status) {
      await this.updateState({
        status: options.status,
        current_activity: `${options.phase} completed`
      });
    }
    await this.emit({
      level: "info",
      type: "phase.completed",
      phase: options.phase,
      agent: options.agent,
      thread_id: options.threadId,
      attempt: options.attempt,
      plan_attempt: options.planAttempt,
      duration_ms: duration,
      message: options.message ?? `${options.phase} completed`,
      attributes: options.attributes
    });
  }

  async phaseFailed(options: PhaseCompleteOptions & { error: unknown }): Promise<void> {
    const duration = this.duration(options);
    this.stopHeartbeat(options);
    await this.emit({
      level: "error",
      type: "phase.failed",
      phase: options.phase,
      agent: options.agent,
      thread_id: options.threadId,
      attempt: options.attempt,
      plan_attempt: options.planAttempt,
      duration_ms: duration,
      message:
        options.error instanceof Error
          ? sanitizeText(options.error.message)
          : sanitizeText(String(options.error)),
      attributes: options.attributes
    });
  }

  async artifactWritten(
    phase: WorkflowPhase,
    artifact: string,
    options: {
      agent?: string;
      attempt?: number;
      planAttempt?: number;
      threadId?: string;
      attributes?: Record<string, AgentLoopEventAttribute | undefined>;
    } = {}
  ): Promise<void> {
    await this.emit({
      level: "info",
      type: "artifact.written",
      phase,
      agent: options.agent,
      attempt: options.attempt,
      plan_attempt: options.planAttempt,
      thread_id: options.threadId,
      message: `Artifact written: ${artifact}`,
      attributes: { artifact, ...options.attributes }
    });
  }

  async decisionMade(
    phase: WorkflowPhase,
    decision: string,
    options: {
      agent?: string;
      attempt?: number;
      planAttempt?: number;
      threadId?: string;
      summary?: string;
    } = {}
  ): Promise<void> {
    await this.emit({
      level: "info",
      type: "decision.made",
      phase,
      agent: options.agent,
      attempt: options.attempt,
      plan_attempt: options.planAttempt,
      thread_id: options.threadId,
      message: options.summary ? sanitizeText(options.summary) : `Decision: ${decision}`,
      attributes: { decision }
    });
  }

  async setCurrentActivity(input: {
    phase?: WorkflowPhase;
    agent?: string;
    activity: string;
    threadId?: string;
    turnId?: string;
  }): Promise<void> {
    this.recordLatestActivity(input);
    await this.updateState({
      current_phase: input.phase,
      current_agent: input.agent,
      current_activity: input.activity,
      current_thread_id: input.threadId,
      current_turn_id: input.turnId
    });
  }

  async codexEvent(event: CodexRunnerEvent): Promise<void> {
    if (event.type === "schema_validation_failed") {
      await this.emit({
        level: "warn",
        type: "schema.validation_failed",
        phase: event.phase,
        agent: event.agent,
        thread_id: event.threadId,
        turn_id: event.turnId,
        attempt: event.workflowAttempt,
        plan_attempt: event.planAttempt,
        message: sanitizeText(event.error),
        attributes: {
          turn_attempt: event.turnAttempt,
          max_repair_attempts: event.maxRepairAttempts
        }
      });
      return;
    }

    if (event.type === "schema_repair_turn_started") {
      await this.emit({
        level: "info",
        type: "schema.repair_started",
        phase: event.phase,
        agent: event.agent,
        thread_id: event.threadId,
        turn_id: event.turnId,
        attempt: event.workflowAttempt,
        plan_attempt: event.planAttempt,
        message: `Schema repair attempt ${event.repairAttempt}`,
        attributes: {
          repair_attempt: event.repairAttempt,
          max_repair_attempts: event.maxRepairAttempts
        }
      });
      return;
    }

    if (event.type === "schema_repair_exhausted") {
      await this.emit({
        level: "error",
        type: "schema.repair_exhausted",
        phase: event.phase,
        agent: event.agent,
        thread_id: event.threadId,
        turn_id: event.turnId,
        attempt: event.workflowAttempt,
        plan_attempt: event.planAttempt,
        message: sanitizeText(event.error),
        attributes: {
          turn_attempts: event.turnAttempts,
          max_repair_attempts: event.maxRepairAttempts
        }
      });
      return;
    }

    if (event.type === "agent_turn_started") {
      await this.setCurrentActivity({
        phase: event.phase,
        agent: event.agent,
        threadId: event.threadId,
        turnId: event.turnId,
        activity: "agent turn running"
      });
      await this.emit({
        level: "info",
        type: "agent.turn.started",
        phase: event.phase,
        agent: event.agent,
        thread_id: event.threadId,
        turn_id: event.turnId,
        attempt: event.workflowAttempt,
        plan_attempt: event.planAttempt,
        message: "Agent turn started"
      });
      return;
    }

    if (event.type === "agent_turn_completed" || event.type === "agent_turn_failed") {
      await this.emit({
        level: event.type === "agent_turn_failed" ? "error" : "info",
        type: event.type === "agent_turn_failed" ? "agent.turn.failed" : "agent.turn.completed",
        phase: event.phase,
        agent: event.agent,
        thread_id: event.threadId,
        turn_id: event.turnId,
        attempt: event.workflowAttempt,
        plan_attempt: event.planAttempt,
        duration_ms: event.durationMs,
        message:
          event.type === "agent_turn_failed" ? sanitizeText(event.error) : "Agent turn completed"
      });
      return;
    }

    if (event.type === "agent_activity") {
      const subagentEvent = event.attributes?.subagent_event;
      if (
        subagentEvent === "started" ||
        subagentEvent === "completed" ||
        subagentEvent === "failed"
      ) {
        const type: AgentLoopEvent["type"] =
          subagentEvent === "started"
            ? "subagent.started"
            : subagentEvent === "completed"
              ? "subagent.completed"
              : "subagent.failed";
        await this.emit({
          level: subagentEvent === "failed" ? "warn" : event.level,
          type,
          phase: event.phase,
          agent: event.agent,
          thread_id: event.threadId,
          turn_id: event.turnId,
          attempt: event.workflowAttempt,
          plan_attempt: event.planAttempt,
          message: event.message,
          attributes: {
            ...event.attributes,
            parent_phase: event.phase ?? null
          }
        });
        return;
      }
    }

    await this.setCurrentActivity({
      phase: event.phase,
      agent: event.agent,
      threadId: event.threadId,
      turnId: event.turnId,
      activity: event.message
    });
    await this.emit({
      level: event.level,
      type: "agent.activity",
      phase: event.phase,
      agent: event.agent,
      thread_id: event.threadId,
      turn_id: event.turnId,
      attempt: event.workflowAttempt,
      plan_attempt: event.planAttempt,
      message: event.message,
      attributes: event.attributes
    });
  }

  async verifierCommandStarted(input: {
    command: string;
    attempt?: number;
    laneId?: string;
  }): Promise<void> {
    await this.setCurrentActivity({
      phase: "verifier",
      agent: "agent-loop-verifier",
      activity: `running ${sanitizeText(input.command, 100)}`
    });
    await this.emit({
      level: "info",
      type: "verifier.command.started",
      phase: "verifier",
      agent: "agent-loop-verifier",
      attempt: input.attempt,
      message: `Verifier command started: ${sanitizeText(input.command, 100)}`,
      attributes: { command: input.command, lane_id: input.laneId }
    });
  }

  async verifierCommandCompleted(input: {
    command: string;
    attempt?: number;
    laneId?: string;
    exitCode: number | null;
    durationMs: number;
    timedOut: boolean;
    stdoutBytes: number;
    stderrBytes: number;
  }): Promise<void> {
    await this.emit({
      level: input.exitCode === 0 ? "info" : "warn",
      type: "verifier.command.completed",
      phase: "verifier",
      agent: "agent-loop-verifier",
      attempt: input.attempt,
      duration_ms: input.durationMs,
      message: `Verifier command completed: ${sanitizeText(input.command, 100)}`,
      attributes: {
        command: input.command,
        exit_code: input.exitCode,
        timed_out: input.timedOut,
        stdout_bytes: input.stdoutBytes,
        stderr_bytes: input.stderrBytes,
        lane_id: input.laneId
      }
    });
  }

  async workflowEvent(input: {
    type: AgentLoopEvent["type"];
    level?: AgentLoopEvent["level"];
    phase?: WorkflowPhase;
    agent?: string;
    attempt?: number;
    planAttempt?: number;
    threadId?: string;
    turnId?: string;
    durationMs?: number;
    message: string;
    attributes?: Record<string, AgentLoopEventAttribute | undefined>;
  }): Promise<void> {
    await this.emit({
      level: input.level ?? "info",
      type: input.type,
      phase: input.phase,
      agent: input.agent,
      attempt: input.attempt,
      plan_attempt: input.planAttempt,
      thread_id: input.threadId,
      turn_id: input.turnId,
      duration_ms: input.durationMs,
      message: input.message,
      attributes: input.attributes
    });
  }

  async updateStatus(status: WorkflowStatus): Promise<void> {
    await this.updateState({ status });
  }

  async updateTerminalStatus(status: WorkflowStatus): Promise<void> {
    this.stopHeartbeat();
    await this.updateState({
      status,
      completed_at: new Date().toISOString(),
      current_phase: undefined,
      current_agent: undefined,
      current_activity: undefined,
      current_thread_id: undefined,
      current_turn_id: undefined
    });
  }

  async updateState(partial: Partial<WorkflowState>): Promise<void> {
    await this.options.store.updateState<WorkflowState>({
      ...partial,
      updated_at: new Date().toISOString()
    });
  }

  async flush(): Promise<void> {
    this.stopHeartbeat();
    await this.options.logger.flush();
  }

  private async emit(
    event: Omit<AgentLoopEvent, "timestamp" | "run_id" | "attributes"> & {
      timestamp?: string;
      attributes?: Record<string, AgentLoopEventAttribute | undefined>;
    }
  ): Promise<void> {
    const timestamp = event.timestamp ?? this.timestamp();
    const attributes = this.options.redact
      ? sanitizeAttributes(event.attributes)
      : event.attributes
        ? eventAttributes(event.attributes)
        : undefined;
    await this.options.logger.emit({
      ...event,
      timestamp,
      run_id: this.options.runId,
      message: this.options.redact ? sanitizeText(event.message) : event.message,
      attributes
    });
    await this.updateState({ last_event_at: timestamp });
  }

  private timestamp(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private nowMs(): number {
    return this.options.now?.().getTime() ?? Date.now();
  }

  private duration(
    options: Pick<PhaseCompleteOptions, "phase" | "attempt" | "planAttempt">
  ): number | undefined {
    const start = this.phaseStartedAt.get(phaseKey(options));
    if (start === undefined) {
      return undefined;
    }
    return this.nowMs() - start;
  }

  private startHeartbeat(options: PhaseStartOptions, startedAtMs: number): void {
    this.stopHeartbeat();
    this.activePhase = {
      phase: options.phase,
      agent: options.agent,
      threadId: options.threadId,
      attempt: options.attempt,
      planAttempt: options.planAttempt,
      startedAtMs,
      latestActivity: options.message ?? `${options.phase} running`
    };

    const intervalMs = this.options.heartbeatIntervalMs;
    if (intervalMs === null || intervalMs === undefined || intervalMs <= 0) {
      return;
    }

    this.heartbeatTimer = setInterval(() => {
      void this.emitHeartbeat();
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(
    options?: Pick<PhaseCompleteOptions, "phase" | "attempt" | "planAttempt">
  ): void {
    if (options && this.activePhase && phaseKey(options) !== phaseKey(this.activePhase)) {
      return;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.activePhase = null;
  }

  private recordLatestActivity(input: { phase?: WorkflowPhase; activity: string }): void {
    if (!this.activePhase) {
      return;
    }
    if (input.phase && input.phase !== this.activePhase.phase) {
      return;
    }
    this.activePhase.latestActivity = sanitizeText(input.activity, 160);
  }

  private async emitHeartbeat(): Promise<void> {
    if (!this.activePhase || this.heartbeatInFlight) {
      return;
    }
    const activePhase = this.activePhase;
    this.heartbeatInFlight = true;
    try {
      if (this.activePhase !== activePhase) {
        return;
      }
      const elapsedMs = Math.max(0, this.nowMs() - activePhase.startedAtMs);
      await this.emit({
        level: "info",
        type: "phase.heartbeat",
        phase: activePhase.phase,
        agent: activePhase.agent,
        thread_id: activePhase.threadId,
        attempt: activePhase.attempt,
        plan_attempt: activePhase.planAttempt,
        duration_ms: elapsedMs,
        message: `${activePhase.phase} still running`,
        attributes: {
          elapsed_ms: elapsedMs,
          latest_activity: activePhase.latestActivity
        }
      });
    } finally {
      this.heartbeatInFlight = false;
    }
  }
}

function phaseKey(
  options: Pick<PhaseCompleteOptions, "phase" | "attempt" | "planAttempt">
): string {
  return `${options.phase}:${options.attempt ?? 0}:${options.planAttempt ?? 0}`;
}

type ActivePhaseContext = {
  phase: WorkflowPhase;
  agent?: string;
  threadId?: string;
  attempt?: number;
  planAttempt?: number;
  startedAtMs: number;
  latestActivity?: string;
};

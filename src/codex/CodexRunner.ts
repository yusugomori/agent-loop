import type { AgentLoopEventAttribute, AgentLoopEventLevel } from "../observability/events.js";
import { validateJson } from "../schemas/index.js";
import type { WorkflowPhase } from "../skills/PhaseSkillRegistry.js";
import type { CodexAppServerClient } from "./AppServerClient.js";
import { extractCodexActivity } from "./activity.js";
import {
  APP_SERVER_METHODS,
  type ApprovalPolicy,
  type ApprovalsReviewer,
  buildReviewStartParams,
  buildThreadStartParams,
  buildTurnStartParams,
  type CodexInputItem,
  isRecord,
  type JsonRpcNotification,
  type RawReviewResult,
  type ReviewStartParams,
  type SandboxPolicy,
  type ThreadRef,
  type ThreadStartParams,
  type TurnStartParams,
  type TurnStartResult,
  textInput
} from "./protocol.js";

export type StartThreadInput = ThreadStartParams;

export type RunTurnInput = {
  threadId: string;
  cwd: string;
  sandboxPolicy: SandboxPolicy;
  input: CodexInputItem[] | string;
  outputSchema?: object;
  model?: string;
  approvalPolicy?: ApprovalPolicy;
  approvalsReviewer?: ApprovalsReviewer;
  timeoutMs?: number;
  maxRepairAttempts?: number;
  phase?: WorkflowPhase;
  agent?: string;
  workflowAttempt?: number;
  planAttempt?: number;
};

export type CodexRunnerOptions = {
  client: CodexAppServerClient;
  defaultTurnTimeoutMs?: number;
  eventSink?: CodexRunnerEventSink;
};

export type CodexRunnerEvent =
  | {
      type: "schema_validation_failed";
      threadId: string;
      turnId?: string;
      cwd: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
      turnAttempt: number;
      maxRepairAttempts: number;
      error: string;
      rawOutput: unknown;
    }
  | {
      type: "schema_repair_turn_started";
      threadId: string;
      turnId?: string;
      cwd: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
      repairAttempt: number;
      maxRepairAttempts: number;
    }
  | {
      type: "schema_repair_exhausted";
      threadId: string;
      turnId?: string;
      cwd: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
      turnAttempts: number;
      maxRepairAttempts: number;
      error: string;
    }
  | {
      type: "agent_turn_started";
      threadId: string;
      turnId: string;
      cwd: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
    }
  | {
      type: "agent_turn_completed";
      threadId: string;
      turnId: string;
      cwd: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
      durationMs: number;
    }
  | {
      type: "agent_turn_failed";
      threadId: string;
      turnId: string;
      cwd: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
      durationMs: number;
      error: string;
    }
  | {
      type: "agent_activity";
      level: AgentLoopEventLevel;
      threadId?: string;
      turnId?: string;
      cwd?: string;
      phase?: WorkflowPhase;
      agent?: string;
      workflowAttempt?: number;
      planAttempt?: number;
      message: string;
      attributes?: Record<string, AgentLoopEventAttribute>;
    };

export type CodexRunnerEventSink = (event: CodexRunnerEvent) => Promise<void> | void;

type TurnWaiter = {
  resolve: (notification: JsonRpcNotification) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type AgentMessageBuffer = {
  itemId: string;
  turnId: string;
  text: string;
  phase?: unknown;
};

type TurnContext = {
  threadId: string;
  cwd: string;
  phase?: WorkflowPhase;
  agent?: string;
  workflowAttempt?: number;
  planAttempt?: number;
  startedAt: number;
};

const DEFAULT_TURN_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_REPAIR_ATTEMPTS = 2;

export class CodexRunner {
  private readonly client: CodexAppServerClient;
  private readonly defaultTurnTimeoutMs: number;
  private readonly eventSink?: CodexRunnerEventSink;
  private readonly completedTurns = new Map<string, JsonRpcNotification>();
  private readonly turnOutputs = new Map<string, unknown>();
  private readonly agentMessageBuffers = new Map<string, AgentMessageBuffer>();
  private readonly turnWaiters = new Map<string, TurnWaiter[]>();
  private readonly turnContexts = new Map<string, TurnContext>();
  private reportedEventSinkError = false;

  constructor(options: CodexRunnerOptions) {
    this.client = options.client;
    this.defaultTurnTimeoutMs = options.defaultTurnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
    this.eventSink = options.eventSink;
    this.client.onNotification((notification) => this.handleNotification(notification));
  }

  async startThread(input: StartThreadInput = {}): Promise<ThreadRef> {
    const result = await this.client.request<unknown>(
      APP_SERVER_METHODS.threadStart,
      buildThreadStartParams(input)
    );

    return {
      id: extractThreadId(result)
    };
  }

  async runTurn<T>(input: RunTurnInput): Promise<T> {
    const maxRepairAttempts = input.maxRepairAttempts ?? DEFAULT_MAX_REPAIR_ATTEMPTS;
    let lastValidationError: Error | null = null;
    let turnInput = normalizeInputItems(input.input);

    for (let attempt = 0; attempt <= maxRepairAttempts; attempt += 1) {
      const raw = await this.runTurnOnce({
        ...input,
        input: turnInput
      });

      if (!input.outputSchema) {
        return raw as T;
      }

      try {
        return validateJson<T>(input.outputSchema, raw);
      } catch (error) {
        lastValidationError = error instanceof Error ? error : new Error(String(error));
        await this.emitEvent({
          type: "schema_validation_failed",
          threadId: input.threadId,
          phase: input.phase,
          agent: input.agent,
          workflowAttempt: input.workflowAttempt,
          planAttempt: input.planAttempt,
          cwd: input.cwd,
          turnAttempt: attempt + 1,
          maxRepairAttempts,
          error: lastValidationError.message,
          rawOutput: raw
        });
        if (attempt < maxRepairAttempts) {
          await this.emitEvent({
            type: "schema_repair_turn_started",
            threadId: input.threadId,
            phase: input.phase,
            agent: input.agent,
            workflowAttempt: input.workflowAttempt,
            planAttempt: input.planAttempt,
            cwd: input.cwd,
            repairAttempt: attempt + 1,
            maxRepairAttempts
          });
          turnInput = buildRepairInput(raw, lastValidationError);
        }
      }
    }

    await this.emitEvent({
      type: "schema_repair_exhausted",
      threadId: input.threadId,
      phase: input.phase,
      agent: input.agent,
      workflowAttempt: input.workflowAttempt,
      planAttempt: input.planAttempt,
      cwd: input.cwd,
      turnAttempts: maxRepairAttempts + 1,
      maxRepairAttempts,
      error: lastValidationError?.message ?? "Turn output did not match schema"
    });
    throw lastValidationError ?? new Error("Turn output did not match schema");
  }

  async startReview(input: ReviewStartParams): Promise<RawReviewResult> {
    return this.client.request<RawReviewResult>(
      APP_SERVER_METHODS.reviewStart,
      buildReviewStartParams(input)
    );
  }

  private async runTurnOnce(
    input: Omit<RunTurnInput, "input"> & { input: CodexInputItem[] }
  ): Promise<unknown> {
    const params: TurnStartParams = buildTurnStartParams({
      threadId: input.threadId,
      cwd: input.cwd,
      sandboxPolicy: input.sandboxPolicy,
      approvalPolicy: input.approvalPolicy ?? "never",
      approvalsReviewer: input.approvalsReviewer,
      input: input.input,
      outputSchema: input.outputSchema,
      model: input.model
    });

    const result = await this.client.request<TurnStartResult>(APP_SERVER_METHODS.turnStart, params);
    const directOutput = extractStructuredOutput(result);
    if (directOutput !== undefined) {
      const directTurnId = maybeExtractTurnId(result);
      if (directTurnId) {
        await this.emitEvent({
          type: "agent_turn_started",
          threadId: input.threadId,
          turnId: directTurnId,
          cwd: input.cwd,
          phase: input.phase,
          agent: input.agent,
          workflowAttempt: input.workflowAttempt,
          planAttempt: input.planAttempt
        });
        await this.emitEvent({
          type: "agent_turn_completed",
          threadId: input.threadId,
          turnId: directTurnId,
          cwd: input.cwd,
          phase: input.phase,
          agent: input.agent,
          workflowAttempt: input.workflowAttempt,
          planAttempt: input.planAttempt,
          durationMs: 0
        });
      }
      return directOutput;
    }

    const turnId = extractTurnId(result);
    const context = {
      threadId: input.threadId,
      cwd: input.cwd,
      phase: input.phase,
      agent: input.agent,
      workflowAttempt: input.workflowAttempt,
      planAttempt: input.planAttempt,
      startedAt: Date.now()
    };
    this.turnContexts.set(turnId, context);
    await this.emitEvent({
      type: "agent_turn_started",
      threadId: input.threadId,
      turnId,
      cwd: input.cwd,
      phase: input.phase,
      agent: input.agent,
      workflowAttempt: input.workflowAttempt,
      planAttempt: input.planAttempt
    });
    try {
      const completed = await this.waitForTurnCompletion(
        turnId,
        input.timeoutMs ?? this.defaultTurnTimeoutMs
      );
      const output =
        this.turnOutputs.get(turnId) ??
        extractStructuredOutput(completed.params) ??
        this.extractBufferedTurnOutput(turnId);
      if (output === undefined) {
        const failureMessage = extractTurnFailure(completed.params);
        if (failureMessage) {
          throw new Error(`Turn failed: ${turnId}: ${failureMessage}`);
        }
        throw new Error(`Turn completed without structured output: ${turnId}`);
      }
      await this.emitEvent({
        type: "agent_turn_completed",
        threadId: input.threadId,
        turnId,
        cwd: input.cwd,
        phase: input.phase,
        agent: input.agent,
        workflowAttempt: input.workflowAttempt,
        planAttempt: input.planAttempt,
        durationMs: Date.now() - context.startedAt
      });
      return output;
    } catch (error) {
      await this.emitEvent({
        type: "agent_turn_failed",
        threadId: input.threadId,
        turnId,
        cwd: input.cwd,
        phase: input.phase,
        agent: input.agent,
        workflowAttempt: input.workflowAttempt,
        planAttempt: input.planAttempt,
        durationMs: Date.now() - context.startedAt,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    } finally {
      this.turnContexts.delete(turnId);
    }
  }

  private waitForTurnCompletion(turnId: string, timeoutMs: number): Promise<JsonRpcNotification> {
    const completed = this.completedTurns.get(turnId);
    if (completed) {
      return Promise.resolve(completed);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for turn completion: ${turnId}`));
      }, timeoutMs);
      const waiter = {
        resolve,
        reject,
        timer
      };
      const waiters = this.turnWaiters.get(turnId) ?? [];
      waiters.push(waiter);
      this.turnWaiters.set(turnId, waiters);
    });
  }

  private handleNotification(notification: JsonRpcNotification): void {
    if (!isRecord(notification.params)) {
      return;
    }

    this.emitActivity(notification);

    if (notification.method === APP_SERVER_METHODS.itemStarted) {
      this.bufferStartedAgentMessage(notification.params);
      return;
    }

    if (notification.method === APP_SERVER_METHODS.agentMessageDelta) {
      this.appendAgentMessageDelta(notification.params);
      return;
    }

    if (
      notification.method === APP_SERVER_METHODS.itemCompleted ||
      notification.method === APP_SERVER_METHODS.rawResponseItemCompleted
    ) {
      const turnId = maybeExtractTurnId(notification.params);
      const output = extractItemOutput(notification.params);
      if (turnId && output !== undefined) {
        this.turnOutputs.set(turnId, output);
      }
      this.clearCompletedAgentMessage(notification.params);
      return;
    }

    if (notification.method !== APP_SERVER_METHODS.turnCompleted) {
      return;
    }

    const turnId = extractTurnId(notification.params);
    const output =
      extractStructuredOutput(notification.params) ??
      extractTurnOutput(notification.params) ??
      this.extractBufferedTurnOutput(turnId);
    if (output !== undefined) {
      this.turnOutputs.set(turnId, output);
    }
    this.completedTurns.set(turnId, notification);
    const waiters = this.turnWaiters.get(turnId) ?? [];
    this.turnWaiters.delete(turnId);

    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(notification);
    }
  }

  private bufferStartedAgentMessage(params: unknown): void {
    if (!isRecord(params) || !isRecord(params.item)) {
      return;
    }
    const item = params.item;
    if (item.type !== "agentMessage" || typeof item.id !== "string") {
      return;
    }
    const turnId = maybeExtractTurnId(params);
    if (!turnId) {
      return;
    }

    this.agentMessageBuffers.set(item.id, {
      itemId: item.id,
      turnId,
      text: typeof item.text === "string" ? item.text : "",
      phase: item.phase
    });
  }

  private appendAgentMessageDelta(params: unknown): void {
    if (
      !isRecord(params) ||
      typeof params.itemId !== "string" ||
      typeof params.delta !== "string"
    ) {
      return;
    }

    const existing = this.agentMessageBuffers.get(params.itemId);
    if (existing) {
      existing.text += params.delta;
      return;
    }

    const turnId = maybeExtractTurnId(params);
    if (turnId) {
      this.agentMessageBuffers.set(params.itemId, {
        itemId: params.itemId,
        turnId,
        text: params.delta
      });
    }
  }

  private clearCompletedAgentMessage(params: unknown): void {
    if (isRecord(params) && isRecord(params.item) && typeof params.item.id === "string") {
      this.agentMessageBuffers.delete(params.item.id);
    }
  }

  private extractBufferedTurnOutput(turnId: string): unknown {
    const buffers = [...this.agentMessageBuffers.values()].filter(
      (buffer) => buffer.turnId === turnId
    );
    for (const buffer of buffers.reverse()) {
      const output = extractMessageOutput({
        type: "agentMessage",
        text: buffer.text,
        phase: buffer.phase
      });
      if (output !== undefined) {
        return output;
      }
    }
    return undefined;
  }

  private async emitEvent(event: CodexRunnerEvent): Promise<void> {
    if (!this.eventSink) {
      return;
    }

    try {
      await this.eventSink(event);
    } catch (error) {
      this.reportEventSinkError(error);
    }
  }

  private emitActivity(notification: JsonRpcNotification): void {
    const activity = extractCodexActivity(notification);
    if (!activity) {
      return;
    }
    const turnId = maybeExtractTurnId(notification.params);
    const context = turnId ? this.turnContexts.get(turnId) : undefined;
    void this.emitEvent({
      type: "agent_activity",
      level: activity.level,
      threadId: context?.threadId ?? maybeExtractThreadId(notification.params),
      turnId,
      cwd: context?.cwd,
      phase: context?.phase,
      agent: context?.agent,
      workflowAttempt: context?.workflowAttempt,
      planAttempt: context?.planAttempt,
      message: activity.message,
      attributes: activity.attributes
    });
  }

  private reportEventSinkError(error: unknown): void {
    if (this.reportedEventSinkError) {
      return;
    }

    this.reportedEventSinkError = true;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`agent-loop: failed to write codex runner event log: ${message}\n`);
  }
}

function normalizeInputItems(input: CodexInputItem[] | string): CodexInputItem[] {
  return typeof input === "string" ? [textInput(input)] : input;
}

function buildRepairInput(rawOutput: unknown, error: Error): CodexInputItem[] {
  return [
    textInput(
      [
        "The previous turn output did not match the required outputSchema.",
        `Validation error: ${error.message}`,
        "Return only corrected JSON matching the schema.",
        "",
        "Previous output:",
        JSON.stringify(rawOutput, null, 2)
      ].join("\n")
    )
  ];
}

function extractThreadId(value: unknown): string {
  if (isRecord(value)) {
    const threadId = value.threadId ?? value.thread_id ?? value.id;
    if (typeof threadId === "string" && threadId.length > 0) {
      return threadId;
    }

    if (isRecord(value.thread)) {
      const nested = value.thread.id;
      if (typeof nested === "string" && nested.length > 0) {
        return nested;
      }
    }
  }

  throw new Error("thread/start response did not include a thread id");
}

function extractTurnId(value: unknown): string {
  const turnId = maybeExtractTurnId(value);
  if (turnId) {
    return turnId;
  }

  throw new Error("turn/start response did not include a turn id");
}

function maybeExtractTurnId(value: unknown): string | undefined {
  if (isRecord(value)) {
    const turnId = value.turnId ?? value.turn_id ?? value.id;
    if (typeof turnId === "string" && turnId.length > 0) {
      return turnId;
    }

    if (isRecord(value.turn)) {
      const nested = value.turn.id ?? value.turn.turnId ?? value.turn.turn_id;
      if (typeof nested === "string" && nested.length > 0) {
        return nested;
      }
    }
  }

  return undefined;
}

function maybeExtractThreadId(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const threadId = value.threadId ?? value.thread_id;
  return typeof threadId === "string" && threadId.length > 0 ? threadId : undefined;
}

function extractStructuredOutput(value: unknown): unknown {
  if (isRecord(value)) {
    if ("structuredOutput" in value) {
      return parseJsonStringIfNeeded(value.structuredOutput);
    }
    if ("structured_output" in value) {
      return parseJsonStringIfNeeded(value.structured_output);
    }
    if ("output" in value) {
      return parseJsonStringIfNeeded(value.output);
    }
    if ("result" in value) {
      return parseJsonStringIfNeeded(value.result);
    }
  }

  return undefined;
}

function extractTurnOutput(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.turn) || !Array.isArray(value.turn.items)) {
    return undefined;
  }

  for (const item of [...value.turn.items].reverse()) {
    const output = extractMessageOutput(item);
    if (output !== undefined) {
      return output;
    }
  }

  return undefined;
}

function extractTurnFailure(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const turn = isRecord(value.turn) ? value.turn : value;
  const status = typeof turn.status === "string" ? turn.status : undefined;
  const error = turn.error;
  if (isRecord(error) && typeof error.message === "string" && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  if (status && status !== "completed") {
    return `turn status was ${status}`;
  }
  return undefined;
}

function extractItemOutput(value: unknown): unknown {
  if (!isRecord(value)) {
    return undefined;
  }

  const direct = extractStructuredOutput(value);
  if (direct !== undefined) {
    return direct;
  }

  return extractMessageOutput(value.item);
}

function extractMessageOutput(item: unknown): unknown {
  if (!isRecord(item) || typeof item.type !== "string") {
    return undefined;
  }

  if (item.type === "agentMessage" && typeof item.text === "string") {
    const parsed = parseJsonStringIfNeeded(item.text);
    if (isCommentaryMessage(item) && parsed === item.text) {
      return undefined;
    }
    return parsed;
  }

  if (item.type === "message" && item.role === "assistant" && Array.isArray(item.content)) {
    const text = item.content
      .filter((contentItem) => isRecord(contentItem) && contentItem.type === "output_text")
      .map((contentItem) => String(contentItem.text ?? ""))
      .join("");
    if (text.length > 0) {
      const parsed = parseJsonStringIfNeeded(text);
      if (isCommentaryMessage(item) && parsed === text) {
        return undefined;
      }
      return parsed;
    }
  }

  return undefined;
}

function isCommentaryMessage(item: Record<string, unknown>): boolean {
  return item.phase === "commentary";
}

function parseJsonStringIfNeeded(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }

  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
    return value;
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

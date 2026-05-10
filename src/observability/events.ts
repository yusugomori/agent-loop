import type { WorkflowPhase } from "../skills/PhaseSkillRegistry.js";

export type AgentLoopEventLevel = "trace" | "debug" | "info" | "warn" | "error";
export type AgentLoopLogLevel = AgentLoopEventLevel | "silent";
export type AgentLoopLogFormat = "pretty" | "json";
export type AgentLoopOtelProtocol = "http/protobuf" | "grpc";

export type AgentLoopEventAttribute = string | number | boolean | null;

export type AgentLoopEventType =
  | "run.started"
  | "run.completed"
  | "run.failed"
  | "yolo_mode.enabled"
  | "phase.started"
  | "phase.completed"
  | "phase.failed"
  | "phase.heartbeat"
  | "agent.thread.started"
  | "agent.turn.started"
  | "agent.turn.completed"
  | "agent.turn.failed"
  | "agent.activity"
  | "subagent.started"
  | "subagent.completed"
  | "subagent.failed"
  | "lane.plan.started"
  | "lane.plan.policy_checked"
  | "lane.plan.revision_requested"
  | "lane.plan.invalid"
  | "lane.plan.completed"
  | "lane.started"
  | "lane.completed"
  | "lane.failed"
  | "lane.retry_scheduled"
  | "lane.skipped"
  | "integration.started"
  | "integration.completed"
  | "integration.failed"
  | "final_gate.started"
  | "final_gate.completed"
  | "stopped.handoff_written"
  | "resume.point.inferred"
  | "resume.started"
  | "resume.completed"
  | "resume.failed"
  | "verifier.command.started"
  | "verifier.command.completed"
  | "artifact.written"
  | "decision.made"
  | "schema.validation_failed"
  | "schema.repair_started"
  | "schema.repair_exhausted";

export type AgentLoopEvent = {
  timestamp: string;
  level: AgentLoopEventLevel;
  type: AgentLoopEventType;
  run_id: string;
  message: string;
  phase?: WorkflowPhase;
  agent?: string;
  attempt?: number;
  plan_attempt?: number;
  thread_id?: string;
  turn_id?: string;
  duration_ms?: number;
  attributes?: Record<string, AgentLoopEventAttribute>;
};

const LEVEL_ORDER: Record<AgentLoopEventLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50
};

export const AGENT_LOOP_LOG_LEVELS: AgentLoopLogLevel[] = [
  "silent",
  "error",
  "warn",
  "info",
  "debug",
  "trace"
];

export const AGENT_LOOP_LOG_FORMATS: AgentLoopLogFormat[] = ["pretty", "json"];
export const AGENT_LOOP_OTEL_PROTOCOLS: AgentLoopOtelProtocol[] = ["http/protobuf", "grpc"];

export function isLogLevel(value: string): value is AgentLoopLogLevel {
  return (AGENT_LOOP_LOG_LEVELS as string[]).includes(value);
}

export function isLogFormat(value: string): value is AgentLoopLogFormat {
  return (AGENT_LOOP_LOG_FORMATS as string[]).includes(value);
}

export function isOtelProtocol(value: string): value is AgentLoopOtelProtocol {
  return (AGENT_LOOP_OTEL_PROTOCOLS as string[]).includes(value);
}

export function isLevelEnabled(level: AgentLoopEventLevel, minimum: AgentLoopLogLevel): boolean {
  if (minimum === "silent") {
    return false;
  }
  return LEVEL_ORDER[level] >= LEVEL_ORDER[minimum];
}

export function eventAttributes(
  attributes: Record<string, AgentLoopEventAttribute | undefined>
): Record<string, AgentLoopEventAttribute> {
  return Object.fromEntries(
    Object.entries(attributes).filter(
      (entry): entry is [string, AgentLoopEventAttribute] => entry[1] !== undefined
    )
  );
}

import type { WorkflowPhase } from "../skills/PhaseSkillRegistry.js";
import type { AgentLoopEvent } from "./events.js";

export type HumanProgressFormatterOptions = {
  detail?: boolean;
};

export type HumanProgressSeverity = "ok" | "warn" | "error" | "running" | "neutral";

const PHASE_LABELS: Record<WorkflowPhase, string> = {
  requirements: "Requirements",
  researcher: "Research",
  planner: "Planning",
  plan_reviewer: "Plan Review",
  lane_planner: "Lane Planning",
  implementer: "Implementation",
  verifier: "Verification",
  integrator: "Integration",
  reviewer: "Review",
  summarizer: "Summary"
};

export class HumanProgressFormatter {
  private readonly detail: boolean;

  constructor(options: HumanProgressFormatterOptions = {}) {
    this.detail = options.detail ?? false;
  }

  format(event: AgentLoopEvent): string[] {
    switch (event.type) {
      case "run.started":
        return formatRunStarted(event);
      case "run.completed":
        return formatRunCompleted(event);
      case "run.failed":
        return formatRunFailed(event);
      case "yolo_mode.enabled":
        return [`[warn] ${event.message}`];
      case "phase.started":
        return formatPhaseStarted(event);
      case "phase.completed":
        return formatPhaseCompleted(event);
      case "phase.failed":
        return formatPhaseFailed(event);
      case "phase.heartbeat":
        return formatPhaseHeartbeat(event);
      case "artifact.written":
        return formatArtifactWritten(event);
      case "decision.made":
        return formatDecision(event);
      case "subagent.started":
      case "subagent.completed":
      case "subagent.failed":
        return formatSubagentEvent(event);
      case "lane.plan.started":
      case "lane.plan.policy_checked":
      case "lane.plan.revision_requested":
      case "lane.plan.invalid":
      case "lane.plan.completed":
      case "lane.started":
      case "lane.completed":
      case "lane.failed":
      case "lane.retry_scheduled":
      case "lane.skipped":
        return formatLaneEvent(event);
      case "integration.started":
      case "integration.completed":
      case "integration.failed":
        return formatIntegrationEvent(event);
      case "final_gate.started":
      case "final_gate.completed":
        return formatFinalGateEvent(event);
      case "stopped.handoff_written":
        return [`[stopped] ${event.message}`];
      case "resume.point.inferred":
      case "resume.started":
      case "resume.completed":
      case "resume.failed":
        return formatResumeEvent(event);
      case "verifier.command.started":
        return formatVerifierCommandStarted(event);
      case "verifier.command.completed":
        return formatVerifierCommandCompleted(event);
      case "agent.thread.started":
      case "agent.turn.started":
      case "agent.turn.completed":
        return this.detail ? [formatDebugActivity(event)] : [];
      case "agent.turn.failed":
        return [formatFailureActivity("turn failed", event)];
      case "agent.activity":
        return formatAgentActivity(event, this.detail);
      case "schema.validation_failed":
        return [`[warn] Schema validation failed: ${event.message}`];
      case "schema.repair_started":
        return [`  - schema repair: ${attributeText(event, "repair_attempt") ?? event.message}`];
      case "schema.repair_exhausted":
        return [`[failed] Schema repair exhausted: ${event.message}`];
      default:
        return formatFallback(event, this.detail);
    }
  }
}

export function formatHumanProgressEvent(
  event: AgentLoopEvent,
  options: HumanProgressFormatterOptions = {}
): string[] {
  return new HumanProgressFormatter(options).format(event);
}

export function humanProgressSeverity(event: AgentLoopEvent): HumanProgressSeverity {
  if (event.level === "error") {
    return "error";
  }

  if (event.type === "verifier.command.completed") {
    const timedOut = booleanAttribute(event, "timed_out");
    const exitCode = numberAttribute(event, "exit_code");
    return !timedOut && exitCode === 0 ? "ok" : "warn";
  }

  if (event.level === "warn") {
    return "warn";
  }

  switch (event.type) {
    case "run.completed":
    case "phase.completed":
    case "subagent.completed":
    case "lane.plan.completed":
    case "lane.plan.policy_checked":
    case "lane.completed":
    case "integration.completed":
    case "final_gate.completed":
    case "resume.completed":
      return "ok";
    case "run.failed":
    case "phase.failed":
    case "agent.turn.failed":
    case "lane.plan.invalid":
    case "integration.failed":
    case "resume.failed":
    case "schema.repair_exhausted":
      return "error";
    case "schema.validation_failed":
    case "subagent.failed":
    case "lane.plan.revision_requested":
    case "lane.failed":
    case "lane.skipped":
      return "warn";
    case "phase.started":
    case "phase.heartbeat":
    case "agent.turn.started":
    case "verifier.command.started":
      return "running";
    case "agent.activity":
      return isVisibleAgentActivity(event) ? "running" : "neutral";
    default:
      return "neutral";
  }
}

export function isLiveProgressEvent(event: AgentLoopEvent): boolean {
  if (event.level === "warn" || event.level === "error") {
    return false;
  }
  return (
    event.type === "phase.started" ||
    event.type === "phase.heartbeat" ||
    event.type === "verifier.command.started" ||
    (event.type === "agent.activity" && isVisibleAgentActivity(event))
  );
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) {
    return "unknown";
  }
  if (ms < 1000) {
    return `${Math.max(0, Math.round(ms))}ms`;
  }
  if (ms < 60000) {
    const seconds = ms / 1000;
    return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
  }
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m${seconds}s`;
}

export function phaseLabel(phase: WorkflowPhase | string | undefined): string {
  if (phase && isWorkflowPhase(phase)) {
    return PHASE_LABELS[phase];
  }
  if (!phase) {
    return "Phase";
  }
  return phase
    .split(/[_-]/)
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

export function compactId(id: string | undefined): string | undefined {
  if (!id) {
    return undefined;
  }
  return id.length > 12 ? `${id.slice(0, 8)}...` : id;
}

export function quoteIfNeeded(value: string): string {
  return /\s/.test(value) ? JSON.stringify(value) : value;
}

function formatRunStarted(event: AgentLoopEvent): string[] {
  const lines = [`[run] ${event.run_id}`];
  const details = [
    attributePair(event, "repo"),
    attributePair(event, "mode"),
    attributePair(event, "agent_loop_mode"),
    attributePair(event, "run_root")
  ].filter((line): line is string => Boolean(line));
  lines.push(...details.map((detail) => `      ${detail}`));
  return lines;
}

function formatRunCompleted(event: AgentLoopEvent): string[] {
  const status = attributeText(event, "status");
  return [`[done] Run completed${status ? ` status=${status}` : ""}`];
}

function formatRunFailed(event: AgentLoopEvent): string[] {
  return [`[failed] Run failed`, `        ${event.message}`];
}

function formatPhaseStarted(event: AgentLoopEvent): string[] {
  const label = phaseLabel(event.phase);
  const header = `${formatAttemptPrefix(event)} ${label}`;
  const context = formatContext(event);
  return context ? [header, `        ${context}`] : [header];
}

function formatPhaseCompleted(event: AgentLoopEvent): string[] {
  return [`[ok] ${phaseLabel(event.phase)} completed in ${formatDuration(event.duration_ms)}`];
}

function formatPhaseFailed(event: AgentLoopEvent): string[] {
  const label = phaseLabel(event.phase);
  const duration =
    event.duration_ms === undefined ? "" : ` in ${formatDuration(event.duration_ms)}`;
  return [`[failed] ${label} failed${duration}`, `        ${event.message}`];
}

function formatPhaseHeartbeat(event: AgentLoopEvent): string[] {
  const elapsed = numberAttribute(event, "elapsed_ms") ?? event.duration_ms ?? undefined;
  const lines = [`[still] ${phaseLabel(event.phase)} running for ${formatDuration(elapsed)}`];
  const latest = attributeText(event, "latest_activity");
  if (latest) {
    lines.push(`        latest=${latest}`);
  }
  return lines;
}

function formatArtifactWritten(event: AgentLoopEvent): string[] {
  const artifact = attributeText(event, "artifact");
  return [`  - wrote ${artifact ?? "artifact"}`];
}

function formatDecision(event: AgentLoopEvent): string[] {
  const decision = attributeText(event, "decision");
  return [`  - decision: ${decision ?? event.message}`];
}

function formatVerifierCommandStarted(event: AgentLoopEvent): string[] {
  const command = attributeText(event, "command") ?? event.message;
  const lane = attributeText(event, "lane_id");
  return [`  - running${lane ? ` lane=${lane}` : ""}: ${command}`];
}

function formatVerifierCommandCompleted(event: AgentLoopEvent): string[] {
  const command = attributeText(event, "command") ?? event.message;
  const timedOut = booleanAttribute(event, "timed_out");
  const exitCode = numberAttribute(event, "exit_code");
  const lane = attributeText(event, "lane_id");
  const laneSuffix = lane ? ` lane=${lane}` : "";
  const duration = ` in ${formatDuration(event.duration_ms)}`;
  if (timedOut) {
    return [`  - timed out${laneSuffix}: ${command}${duration}`];
  }
  if (exitCode === 0) {
    return [`  - passed${laneSuffix}: ${command}${duration}`];
  }
  const suffix = exitCode === undefined ? "" : ` exit=${exitCode}`;
  return [`  - failed${laneSuffix}: ${command}${suffix}${duration}`];
}

function formatSubagentEvent(event: AgentLoopEvent): string[] {
  const role = attributeText(event, "subagent_role") ?? attributeText(event, "role");
  const suffix = role ? ` role=${role}` : "";
  if (event.type === "subagent.failed") {
    return [`  - subagent failed${suffix}: ${event.message}`];
  }
  if (event.type === "subagent.completed") {
    return [`  - subagent completed${suffix}`];
  }
  return [`  - subagent started${suffix}`];
}

function formatLaneEvent(event: AgentLoopEvent): string[] {
  const lane = attributeText(event, "lane_id");
  const suffix = lane ? ` lane=${lane}` : "";
  if (event.type === "lane.plan.invalid") {
    return [`[failed] ${event.message}`];
  }
  if (event.type === "lane.plan.revision_requested") {
    return [`[warn] ${event.message}`];
  }
  if (event.type === "lane.plan.policy_checked" && event.level === "warn") {
    return [`[warn] ${event.message}`];
  }
  if (event.type === "lane.retry_scheduled") {
    return [`  - lane retry scheduled${suffix}`];
  }
  if (event.type === "lane.failed" || event.type === "lane.skipped") {
    return [`[warn] ${event.message}${suffix}`];
  }
  return [`  - ${event.message}${suffix}`];
}

function formatIntegrationEvent(event: AgentLoopEvent): string[] {
  if (event.type === "integration.failed") {
    return [`[failed] Integration: ${event.message}`];
  }
  return [`  - ${event.message}`];
}

function formatFinalGateEvent(event: AgentLoopEvent): string[] {
  const gate = attributeText(event, "gate");
  return [`  - final gate${gate ? ` ${gate}` : ""}: ${event.message}`];
}

function formatResumeEvent(event: AgentLoopEvent): string[] {
  const point = attributeText(event, "resume_point");
  if (event.type === "resume.failed") {
    return [`[failed] Resume${point ? ` point=${point}` : ""}: ${event.message}`];
  }
  return [`  - resume${point ? ` point=${point}` : ""}: ${event.message}`];
}

function formatAgentActivity(event: AgentLoopEvent, detail: boolean): string[] {
  const command = attributeText(event, "command");
  const tool = attributeText(event, "tool");
  const path = attributeText(event, "path");
  const action = humanizeAction(attributeText(event, "action") ?? "activity");

  if (command) {
    return [`  - ${action}: ${command}`];
  }
  if (tool) {
    return [`  - ${action}: ${tool}`];
  }
  if (path) {
    return [`  - ${action}: ${path}`];
  }
  if (detail) {
    return [formatDebugActivity(event)];
  }
  return event.level === "warn" || event.level === "error" ? [formatFallbackLine(event)] : [];
}

function isVisibleAgentActivity(event: AgentLoopEvent): boolean {
  return (
    attributeText(event, "command") !== undefined ||
    attributeText(event, "tool") !== undefined ||
    attributeText(event, "path") !== undefined
  );
}

function formatDebugActivity(event: AgentLoopEvent): string {
  const detail = [
    event.type.replace(/^agent\./, ""),
    event.turn_id ? `turn=${compactId(event.turn_id)}` : null,
    event.duration_ms !== undefined ? `duration=${formatDuration(event.duration_ms)}` : null,
    event.message
  ].filter((value): value is string => Boolean(value));
  return `  - ${detail.join(" ")}`;
}

function formatFailureActivity(prefix: string, event: AgentLoopEvent): string {
  return `  - ${prefix}: ${event.message}`;
}

function formatFallback(event: AgentLoopEvent, detail: boolean): string[] {
  if (detail || event.level === "warn" || event.level === "error") {
    return [formatFallbackLine(event)];
  }
  return [];
}

function formatFallbackLine(event: AgentLoopEvent): string {
  return `[${event.level}] ${event.type}: ${event.message}`;
}

function formatAttemptPrefix(event: AgentLoopEvent): string {
  if (event.attempt !== undefined && isAttemptPhase(event.phase)) {
    return `[attempt ${event.attempt}]`;
  }
  if (
    event.plan_attempt !== undefined &&
    event.plan_attempt > 1 &&
    isPlanRevisionPhase(event.phase)
  ) {
    return `[plan revision ${event.plan_attempt}]`;
  }
  return "[phase]";
}

function formatContext(event: AgentLoopEvent): string {
  return [
    event.phase ? `phase=${event.phase}` : null,
    event.agent ? `agent=${event.agent}` : null,
    event.attempt !== undefined ? `attempt=${event.attempt}` : null,
    event.plan_attempt !== undefined ? `plan_attempt=${event.plan_attempt}` : null,
    event.thread_id ? `thread=${compactId(event.thread_id)}` : null
  ]
    .filter((value): value is string => value !== null)
    .join(" ");
}

function attributePair(event: AgentLoopEvent, key: string): string | undefined {
  const value = attributeText(event, key);
  return value ? `${key}=${quoteIfNeeded(value)}` : undefined;
}

function attributeText(event: AgentLoopEvent, key: string): string | undefined {
  const value = event.attributes?.[key];
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function numberAttribute(event: AgentLoopEvent, key: string): number | undefined {
  const value = event.attributes?.[key];
  return typeof value === "number" ? value : undefined;
}

function booleanAttribute(event: AgentLoopEvent, key: string): boolean | undefined {
  const value = event.attributes?.[key];
  return typeof value === "boolean" ? value : undefined;
}

function humanizeAction(action: string): string {
  return action.replace(/_/g, " ");
}

function isWorkflowPhase(value: string): value is WorkflowPhase {
  return Object.hasOwn(PHASE_LABELS, value);
}

function isAttemptPhase(phase: WorkflowPhase | undefined): boolean {
  return (
    phase === "lane_planner" ||
    phase === "implementer" ||
    phase === "verifier" ||
    phase === "integrator" ||
    phase === "reviewer" ||
    phase === "summarizer"
  );
}

function isPlanRevisionPhase(phase: WorkflowPhase | undefined): boolean {
  return phase === "planner" || phase === "plan_reviewer";
}

import type { AgentLoopEvent } from "../observability/events.js";
import { phaseLabel } from "../observability/humanFormatter.js";
import { classifyWorkflowStatus, type WorkflowStatusClassification } from "../observe/runStatus.js";
import type { ObservedRunEvent } from "../observe/types.js";
import type { RunSnapshot } from "../runs/RunStore.js";
import type { WorkflowPhase } from "../skills/PhaseSkillRegistry.js";

export type AppRunListItem = {
  runId: string;
  runDir: string;
  title: string;
  task: string;
  status: WorkflowStatusClassification;
  statusLabel: string;
  currentPhase: string | null;
  currentActivity: string | null;
  updatedAt: string | null;
  attempts: number;
  planAttempts: number;
  artifactCount: number;
  subagentCount: number;
};

export type AppPhaseStatus = "pending" | "running" | "done" | "failed" | "skipped";

export type AppPhaseRow = {
  id: string;
  label: string;
  status: AppPhaseStatus;
  agent: string | null;
  activity: string | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  attempts: number;
};

export type AppRunMetric = {
  id: string;
  label: string;
  value: string | number;
  tone: "neutral" | "good" | "warning" | "danger";
};

export type AppSubagentRow = {
  id: string;
  role: string;
  label: string;
  status: "running" | "done" | "failed" | "skipped";
  phase: string | null;
  latestActivity: string | null;
  startedAt: string | null;
  completedAt: string | null;
};

export type AppLaneRow = {
  laneId: string;
  status: "pending" | "running" | "passed" | "failed" | "skipped";
  attempts: number;
  worktreePath: string | null;
  artifactCount: number;
};

export type AppArtifactLink = {
  kind: string;
  label: string;
  path: string;
};

export type AppRunDetail = {
  item: AppRunListItem;
  stopReason: string | null;
  phases: AppPhaseRow[];
  metrics: AppRunMetric[];
  subagents: AppSubagentRow[];
  lanes: AppLaneRow[];
  artifacts: AppArtifactLink[];
  summaryPath: string | null;
  finalPatchPath: string | null;
};

const WORKFLOW_PHASES: WorkflowPhase[] = [
  "requirements",
  "researcher",
  "planner",
  "plan_reviewer",
  "lane_planner",
  "implementer",
  "verifier",
  "reviewer",
  "integrator",
  "summarizer"
];

export function toAppRunListItem(
  snapshot: RunSnapshot,
  events: ObservedRunEvent[] = []
): AppRunListItem {
  const state = snapshot.state;
  const title = titleFromSnapshot(snapshot);
  return {
    runId: snapshot.runId,
    runDir: snapshot.runDir,
    title,
    task: taskFromSnapshot(snapshot, title),
    status: state ? classifyWorkflowStatus(state.status) : "pending",
    statusLabel: state ? humanizeStatus(state.status) : "Unknown",
    currentPhase: state?.current_phase ? phaseLabel(state.current_phase) : null,
    currentActivity: state?.current_activity ?? latestActivity(events),
    updatedAt:
      state?.updated_at ??
      state?.last_event_at ??
      state?.completed_at ??
      state?.created_at ??
      latestTimestamp(events),
    attempts: state?.attempt ?? 0,
    planAttempts: state?.plan_attempt ?? 0,
    artifactCount: artifactCount(snapshot),
    subagentCount: subagentRows(snapshot, events).length
  };
}

export function toAppRunDetail(
  snapshot: RunSnapshot,
  events: ObservedRunEvent[] = []
): AppRunDetail {
  const item = toAppRunListItem(snapshot, events);
  const lanes = laneRows(snapshot);
  return {
    item,
    stopReason: stopReasonFromSnapshot(snapshot, item),
    phases: phaseRows(snapshot, events),
    metrics: runMetrics(snapshot, item, lanes),
    subagents: subagentRows(snapshot, events),
    lanes,
    artifacts: artifactLinks(snapshot),
    summaryPath: snapshot.summaryExists ? snapshot.summaryPath : null,
    finalPatchPath: snapshot.finalPatchExists ? snapshot.finalPatchPath : null
  };
}

function titleFromSnapshot(snapshot: RunSnapshot): string {
  return (
    snapshot.latest.requirements?.title ??
    snapshot.latest.plan?.title ??
    firstMarkdownHeading(snapshot.input) ??
    snapshot.runId
  );
}

function taskFromSnapshot(snapshot: RunSnapshot, fallback: string): string {
  const input = snapshot.input?.trim();
  if (!input) {
    return snapshot.latest.requirements?.summary ?? fallback;
  }
  return input.replace(/^#\s+/, "").trim();
}

function stopReasonFromSnapshot(snapshot: RunSnapshot, item: AppRunListItem): string | null {
  const recordedReason = snapshot.state?.stop_reason?.trim();
  if (recordedReason) {
    return recordedReason;
  }
  if (snapshot.state?.status === "max_iterations_reached") {
    return "Stopped because the run reached the configured max iterations.";
  }
  if (snapshot.state?.status === "max_plan_revisions_reached") {
    return "Stopped because the run reached the configured max plan revisions.";
  }
  if (item.status === "stopped") {
    return "No stop reason was recorded for this run.";
  }
  return null;
}

function firstMarkdownHeading(input: string | null): string | null {
  if (!input) {
    return null;
  }
  for (const line of input.split(/\r?\n/)) {
    const match = /^#\s+(.+)$/.exec(line.trim());
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function humanizeStatus(status: string): string {
  return status
    .split("_")
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

function artifactCount(snapshot: RunSnapshot): number {
  return (
    snapshot.artifactFiles.length +
    (snapshot.finalPatchExists ? 1 : 0) +
    (snapshot.summaryExists ? 1 : 0)
  );
}

function phaseRows(snapshot: RunSnapshot, observedEvents: ObservedRunEvent[]): AppPhaseRow[] {
  const rows = new Map<string, AppPhaseRow>();
  for (const phase of WORKFLOW_PHASES) {
    rows.set(phase, emptyPhaseRow(phase));
  }

  for (const observed of observedEvents) {
    const event = toAgentLoopEvent(observed.event);
    if (!event?.phase) {
      continue;
    }

    const row = rows.get(event.phase) ?? emptyPhaseRow(event.phase);
    row.agent = event.agent ?? row.agent;
    row.attempts = Math.max(row.attempts, event.attempt ?? 0, event.plan_attempt ?? 0);

    if (event.type === "phase.started") {
      row.status = "running";
      row.startedAt = event.timestamp;
      row.activity = event.message;
    } else if (event.type === "phase.completed") {
      row.status = "done";
      row.completedAt = event.timestamp;
      row.durationMs = event.duration_ms ?? row.durationMs;
      row.activity = event.message;
    } else if (event.type === "phase.failed") {
      row.status = "failed";
      row.completedAt = event.timestamp;
      row.durationMs = event.duration_ms ?? row.durationMs;
      row.activity = event.message;
    } else if (event.type === "phase.heartbeat" || event.type === "agent.activity") {
      if (row.status === "pending") {
        row.status = "running";
      }
      row.activity = attributeText(event, "latest_activity") ?? event.message ?? row.activity;
    }

    rows.set(event.phase, row);
  }

  applyArtifactPhaseHints(rows, snapshot);

  const state = snapshot.state;
  if (state?.current_phase && classifyWorkflowStatus(state.status) === "running") {
    const row = rows.get(state.current_phase) ?? emptyPhaseRow(state.current_phase);
    row.status = "running";
    row.activity = state.current_activity ?? row.activity;
    row.startedAt = state.current_phase_started_at ?? row.startedAt;
    row.attempts = Math.max(row.attempts, state.attempt, state.plan_attempt);
    rows.set(state.current_phase, row);
  }

  return [...rows.values()];
}

function emptyPhaseRow(phase: string): AppPhaseRow {
  return {
    id: phase,
    label: phaseLabel(phase),
    status: "pending",
    agent: null,
    activity: null,
    startedAt: null,
    completedAt: null,
    durationMs: null,
    attempts: 0
  };
}

function applyArtifactPhaseHints(rows: Map<string, AppPhaseRow>, snapshot: RunSnapshot): void {
  const availability = snapshot.artifactAvailability;
  markDone(rows, "requirements", availability.requirements);
  markDone(rows, "researcher", availability.research);
  markDone(rows, "planner", availability.plan);
  markDone(rows, "plan_reviewer", availability.planReviews > 0);
  markDone(rows, "lane_planner", availability.lanePlan);
  markDone(rows, "implementer", availability.implementations > 0 || availability.laneArtifacts > 0);
  markDone(rows, "verifier", availability.verifications > 0 || availability.finalVerification);
  markDone(rows, "reviewer", availability.reviews > 0 || availability.finalReview);
  markDone(rows, "integrator", availability.integration);
  markDone(rows, "summarizer", snapshot.summaryExists);
}

function markDone(rows: Map<string, AppPhaseRow>, phase: WorkflowPhase, done: boolean): void {
  if (!done) {
    return;
  }
  const row = rows.get(phase);
  if (row && row.status === "pending") {
    row.status = "done";
  }
}

function runMetrics(
  snapshot: RunSnapshot,
  item: AppRunListItem,
  lanes: AppLaneRow[]
): AppRunMetric[] {
  const metrics: AppRunMetric[] = [
    { id: "status", label: "Status", value: item.statusLabel, tone: toneForStatus(item.status) },
    { id: "attempts", label: "Attempts", value: item.attempts, tone: "neutral" },
    { id: "planAttempts", label: "Plan Attempts", value: item.planAttempts, tone: "neutral" },
    { id: "artifacts", label: "Artifacts", value: item.artifactCount, tone: "neutral" },
    { id: "subagents", label: "Subagents", value: item.subagentCount, tone: "neutral" }
  ];

  if (lanes.length > 0) {
    metrics.push({ id: "lanes", label: "Lanes", value: lanes.length, tone: "neutral" });
  }
  if (snapshot.latest.verification?.diff_stats) {
    metrics.push({
      id: "filesChanged",
      label: "Files Changed",
      value: snapshot.latest.verification.diff_stats.files_changed,
      tone: "neutral"
    });
  }

  return metrics;
}

function toneForStatus(status: WorkflowStatusClassification): AppRunMetric["tone"] {
  if (status === "done") {
    return "good";
  }
  if (status === "stopped") {
    return "warning";
  }
  return status === "running" ? "neutral" : "neutral";
}

function subagentRows(snapshot: RunSnapshot, observedEvents: ObservedRunEvent[]): AppSubagentRow[] {
  const rows = new Map<string, AppSubagentRow>();

  for (const subreview of snapshot.latest.review?.subreviews ?? []) {
    rows.set(subreview.role_id, {
      id: subreview.role_id,
      role: subreview.role_id,
      label: subreview.role_label,
      status:
        subreview.coverage_status === "failed"
          ? "failed"
          : subreview.coverage_status === "skipped"
            ? "skipped"
            : "done",
      phase: "Review",
      latestActivity: subreview.summary,
      startedAt: null,
      completedAt: null
    });
  }

  for (const observed of observedEvents) {
    const event = toAgentLoopEvent(observed.event);
    if (
      !event ||
      (event.type !== "subagent.started" &&
        event.type !== "subagent.completed" &&
        event.type !== "subagent.failed")
    ) {
      continue;
    }

    const role =
      attributeText(event, "subagent_role") ??
      attributeText(event, "role") ??
      event.agent ??
      "subagent";
    const id = `${role}:${event.thread_id ?? role}`;
    const previous = rows.get(id);
    rows.set(id, {
      id,
      role,
      label: humanizeStatus(role),
      status:
        event.type === "subagent.started"
          ? "running"
          : event.type === "subagent.failed"
            ? "failed"
            : "done",
      phase: event.phase ? phaseLabel(event.phase) : (previous?.phase ?? null),
      latestActivity: event.message || previous?.latestActivity || null,
      startedAt:
        event.type === "subagent.started" ? event.timestamp : (previous?.startedAt ?? null),
      completedAt:
        event.type === "subagent.completed" || event.type === "subagent.failed"
          ? event.timestamp
          : (previous?.completedAt ?? null)
    });
  }

  return [...rows.values()];
}

function laneRows(snapshot: RunSnapshot): AppLaneRow[] {
  return (snapshot.state?.lanes ?? []).map((lane) => ({
    laneId: lane.lane_id,
    status: lane.status,
    attempts: lane.attempts,
    worktreePath: lane.worktree_path ?? null,
    artifactCount: snapshot.artifactFiles.filter((file) =>
      file.startsWith(`lanes/${lane.lane_id}/`)
    ).length
  }));
}

function artifactLinks(snapshot: RunSnapshot): AppArtifactLink[] {
  return snapshot.artifactPaths.map((filePath) => {
    const name = basenameFromPath(filePath);
    return {
      kind: artifactKind(name),
      label: name,
      path: filePath
    };
  });
}

function artifactKind(fileName: string): string {
  if (fileName.endsWith(".md")) {
    return "markdown";
  }
  if (fileName.endsWith(".diff") || fileName.endsWith(".patch")) {
    return "patch";
  }
  return "json";
}

function basenameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? filePath;
}

function latestActivity(events: ObservedRunEvent[]): string | null {
  for (const observed of [...events].reverse()) {
    const event = toAgentLoopEvent(observed.event);
    if (event?.message) {
      return event.message;
    }
  }
  return null;
}

function latestTimestamp(events: ObservedRunEvent[]): string | null {
  for (const observed of [...events].reverse()) {
    const event = toAgentLoopEvent(observed.event);
    if (event?.timestamp) {
      return event.timestamp;
    }
  }
  return null;
}

function toAgentLoopEvent(value: unknown): AgentLoopEvent | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.type !== "string") {
    return null;
  }
  return record as AgentLoopEvent;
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

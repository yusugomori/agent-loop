import type { WorkflowStatus } from "../workflow/state.js";

export type WorkflowStatusClassification = "running" | "done" | "stopped" | "pending";

const RUNNING_STATUSES = new Set<WorkflowStatus>([
  "prepare_run",
  "requirements_running",
  "research_running",
  "plan_running",
  "plan_gate_running",
  "lane_plan_running",
  "lane_implementation_running",
  "lane_verify_running",
  "lane_review_running",
  "implement_running",
  "verify_running",
  "review_running",
  "integration_running",
  "final_verify_running",
  "final_review_running",
  "summary_running"
]);

const DONE_STATUSES = new Set<WorkflowStatus>(["dry_run_complete", "done"]);

const STOPPED_STATUSES = new Set<WorkflowStatus>([
  "stopped",
  "max_iterations_reached",
  "max_plan_revisions_reached"
]);

export function isTerminalWorkflowStatus(status: WorkflowStatus): boolean {
  return DONE_STATUSES.has(status) || STOPPED_STATUSES.has(status);
}

export function isActiveWorkflowStatus(status: WorkflowStatus): boolean {
  return RUNNING_STATUSES.has(status);
}

export function classifyWorkflowStatus(status: WorkflowStatus): WorkflowStatusClassification {
  if (RUNNING_STATUSES.has(status)) {
    return "running";
  }
  if (DONE_STATUSES.has(status)) {
    return "done";
  }
  if (STOPPED_STATUSES.has(status)) {
    return "stopped";
  }
  return "pending";
}

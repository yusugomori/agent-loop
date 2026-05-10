import type { AgentLoopMode } from "../config.js";
import type { WorkflowPhase } from "../skills/PhaseSkillRegistry.js";

export type WorkflowStatus =
  | "new"
  | "prepare_run"
  | "requirements_running"
  | "requirements_ready"
  | "research_running"
  | "research_ready"
  | "plan_running"
  | "plan_gate_running"
  | "plan_ready"
  | "lane_plan_running"
  | "lane_plan_ready"
  | "lane_implementation_running"
  | "lane_verify_running"
  | "lane_review_running"
  | "lanes_ready"
  | "implement_running"
  | "verify_running"
  | "review_running"
  | "integration_running"
  | "integration_ready"
  | "final_verify_running"
  | "final_review_running"
  | "summary_running"
  | "dry_run_complete"
  | "done"
  | "stopped"
  | "max_iterations_reached"
  | "max_plan_revisions_reached";

export type WorkflowState = {
  run_id: string;
  status: WorkflowStatus;
  attempt: number;
  plan_attempt: number;
  created_at?: string;
  updated_at?: string;
  completed_at?: string;
  cleaned_at?: string;
  commit_sha?: string;
  commit_message?: string;
  config_path?: string;
  run_root?: string;
  worktree_root?: string;
  repo_root?: string;
  worktree_path?: string;
  worktree_created?: boolean;
  worktree_base_ref?: string;
  agent_loop_mode?: AgentLoopMode;
  workflow_mode?: "sequential" | "workstream";
  lane_count?: number;
  lanes?: Array<{
    lane_id: string;
    status: "pending" | "running" | "passed" | "failed" | "skipped";
    attempts: number;
    worktree_path?: string;
    latest_artifacts?: Record<string, string>;
  }>;
  integration?: {
    status: "not_started" | "running" | "completed" | "failed";
    worktree_path?: string;
    attempts: number;
  };
  final_worktree_path?: string;
  stop_reason?: string;
  resume_point?: "lane_plan" | "lane" | "integration" | "final_verification" | "final_review";
  current_phase?: WorkflowPhase;
  current_agent?: string;
  current_activity?: string;
  current_thread_id?: string;
  current_turn_id?: string;
  current_phase_started_at?: string;
  last_event_at?: string;
};

export function initialWorkflowState(runId: string, now = new Date()): WorkflowState {
  const timestamp = now.toISOString();
  return {
    run_id: runId,
    status: "new",
    attempt: 0,
    plan_attempt: 0,
    created_at: timestamp,
    updated_at: timestamp
  };
}

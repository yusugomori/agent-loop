import { describe, expect, it } from "vitest";
import {
  classifyWorkflowStatus,
  isActiveWorkflowStatus,
  isTerminalWorkflowStatus,
  type WorkflowStatusClassification
} from "../src/observe/runStatus.js";
import type { WorkflowStatus } from "../src/workflow/state.js";

const EXPECTED_CLASSIFICATIONS = {
  new: "pending",
  prepare_run: "running",
  requirements_running: "running",
  requirements_ready: "pending",
  research_running: "running",
  research_ready: "pending",
  plan_running: "running",
  plan_gate_running: "running",
  plan_ready: "pending",
  lane_plan_running: "running",
  lane_plan_ready: "pending",
  lane_implementation_running: "running",
  lane_verify_running: "running",
  lane_review_running: "running",
  lanes_ready: "pending",
  implement_running: "running",
  verify_running: "running",
  review_running: "running",
  integration_running: "running",
  integration_ready: "pending",
  final_verify_running: "running",
  final_review_running: "running",
  summary_running: "running",
  dry_run_complete: "done",
  done: "done",
  stopped: "stopped",
  max_iterations_reached: "stopped",
  max_plan_revisions_reached: "stopped"
} satisfies Record<WorkflowStatus, WorkflowStatusClassification>;

describe("workflow status helpers", () => {
  it("classifies every WorkflowStatus value", () => {
    expect(Object.keys(EXPECTED_CLASSIFICATIONS)).toHaveLength(28);

    for (const [status, expected] of Object.entries(EXPECTED_CLASSIFICATIONS) as Array<
      [WorkflowStatus, WorkflowStatusClassification]
    >) {
      expect(classifyWorkflowStatus(status)).toBe(expected);
    }
  });

  it("reports active statuses", () => {
    for (const [status, expected] of Object.entries(EXPECTED_CLASSIFICATIONS) as Array<
      [WorkflowStatus, WorkflowStatusClassification]
    >) {
      expect(isActiveWorkflowStatus(status)).toBe(expected === "running");
    }
  });

  it("reports terminal statuses", () => {
    for (const [status, expected] of Object.entries(EXPECTED_CLASSIFICATIONS) as Array<
      [WorkflowStatus, WorkflowStatusClassification]
    >) {
      expect(isTerminalWorkflowStatus(status)).toBe(expected === "done" || expected === "stopped");
    }
  });
});

import { describe, expect, it } from "vitest";
import { toAppRunDetail, toAppRunListItem } from "../src/app/runViewModels.js";
import type { AgentLoopEvent } from "../src/observability/events.js";
import type { ObservedRunEvent } from "../src/observe/types.js";
import type { RunSnapshot } from "../src/runs/RunStore.js";

describe("app run view models", () => {
  it("maps run status and current activity for list rows", () => {
    const item = toAppRunListItem(
      snapshot({
        state: {
          run_id: "20260509-120000-running",
          status: "requirements_running",
          attempt: 1,
          plan_attempt: 0,
          current_phase: "requirements",
          current_activity: "Collecting requirements",
          updated_at: "2026-05-09T00:00:01.000Z"
        },
        input: "# Fix login\n\nUpdate the login flow.\n",
        latest: {
          requirements: {
            title: "Fix login",
            summary: "Update the login flow.",
            goals: [],
            non_goals: [],
            acceptance_criteria: [],
            constraints: [],
            test_commands: [],
            risk: "low",
            open_questions: []
          },
          plan: null,
          verification: null,
          review: null
        }
      })
    );

    expect(item).toMatchObject({
      title: "Fix login",
      task: "Fix login\n\nUpdate the login flow.",
      status: "running",
      statusLabel: "Requirements Running",
      currentPhase: "Requirements",
      currentActivity: "Collecting requirements",
      updatedAt: "2026-05-09T00:00:01.000Z",
      attempts: 1,
      planAttempts: 0
    });
  });

  it("exposes stopped run reasons for the status detail", () => {
    const detail = toAppRunDetail(
      snapshot({
        state: {
          run_id: "20260509-120000-stopped",
          status: "stopped",
          attempt: 2,
          plan_attempt: 1,
          stop_reason: "final integration diff exceeded policy"
        }
      })
    );

    expect(detail.stopReason).toBe("final integration diff exceeded policy");
  });

  it("builds phase rows from events and artifact hints", () => {
    const detail = toAppRunDetail(
      snapshot({
        artifactFiles: ["requirements.json", "plan.json", "plan-review-initial.json"],
        artifactPaths: [
          "/runs/run/artifacts/requirements.json",
          "/runs/run/artifacts/plan.json",
          "/runs/run/artifacts/plan-review-initial.json"
        ],
        artifactAvailability: {
          ...emptyAvailability(),
          requirements: true,
          plan: true,
          planReviews: 1
        }
      }),
      [
        observed(
          event({ type: "phase.started", phase: "planner", message: "Planning started" }),
          1
        ),
        observed(
          event({
            type: "phase.completed",
            phase: "planner",
            message: "Planning completed",
            duration_ms: 1200
          }),
          2
        )
      ]
    );

    expect(detail.phases.find((phase) => phase.id === "requirements")?.status).toBe("done");
    expect(detail.phases.find((phase) => phase.id === "planner")).toMatchObject({
      label: "Planning",
      status: "done",
      durationMs: 1200
    });
    expect(detail.phases.find((phase) => phase.id === "plan_reviewer")?.status).toBe("done");
  });

  it("derives metrics and subagents from review data and events", () => {
    const detail = toAppRunDetail(
      snapshot({
        latest: {
          requirements: null,
          plan: null,
          verification: {
            ok: true,
            commands: [],
            command_sources: [],
            command_policy_results: [],
            failed_commands: [],
            diff_stats: { files_changed: 3, insertions: 10, deletions: 2 },
            risk_flags: [],
            blocking_risk_flags: [],
            nonblocking_risk_flags: [],
            risk_findings: [],
            manual_verification_results: []
          },
          review: {
            verdict: "approved",
            summary: "Approved",
            blockers: [],
            missing_tests: [],
            next_instructions_for_implementer: [],
            subreview_effective_count: 1,
            subreviews: [
              {
                role_id: "security",
                role_label: "Security",
                summary: "No blockers",
                coverage_status: "used",
                concerns: []
              }
            ]
          }
        }
      }),
      [
        observed(
          event({
            type: "subagent.started",
            phase: "researcher",
            message: "Research subagent started",
            attributes: { subagent_role: "docs" }
          }),
          1
        ),
        observed(
          event({
            type: "subagent.completed",
            phase: "researcher",
            message: "Research subagent completed",
            attributes: { subagent_role: "docs" }
          }),
          2
        )
      ]
    );

    expect(detail.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "subagents", value: 2 }),
        expect.objectContaining({ id: "filesChanged", value: 3 })
      ])
    );
    expect(detail.subagents.map((subagent) => [subagent.role, subagent.status])).toEqual(
      expect.arrayContaining([
        ["security", "done"],
        ["docs", "done"]
      ])
    );
  });

  it("exposes workstream lanes and lane artifact counts", () => {
    const detail = toAppRunDetail(
      snapshot({
        state: {
          run_id: "20260509-120000-view",
          status: "lanes_ready",
          attempt: 1,
          plan_attempt: 1,
          workflow_mode: "workstream",
          lanes: [
            {
              lane_id: "workstream-1",
              status: "passed",
              attempts: 1,
              worktree_path: "/tmp/lane-1"
            },
            {
              lane_id: "workstream-2",
              status: "running",
              attempts: 2
            }
          ]
        },
        artifactFiles: [
          "lanes/workstream-1/implementation.json",
          "lanes/workstream-1/patch.diff",
          "lanes/workstream-2/state.json"
        ],
        artifactPaths: [
          "/runs/run/artifacts/lanes/workstream-1/implementation.json",
          "/runs/run/artifacts/lanes/workstream-1/patch.diff",
          "/runs/run/artifacts/lanes/workstream-2/state.json"
        ]
      })
    );

    expect(detail.lanes).toEqual([
      {
        laneId: "workstream-1",
        status: "passed",
        attempts: 1,
        worktreePath: "/tmp/lane-1",
        artifactCount: 2
      },
      {
        laneId: "workstream-2",
        status: "running",
        attempts: 2,
        worktreePath: null,
        artifactCount: 1
      }
    ]);
    expect(detail.metrics).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "lanes", value: 2 })])
    );
  });

  it("keeps missing optional artifacts nullable", () => {
    const detail = toAppRunDetail(
      snapshot({
        artifactFiles: [],
        artifactPaths: [],
        finalPatchExists: false,
        summaryExists: false
      })
    );

    expect(detail.artifacts).toEqual([]);
    expect(detail.finalPatchPath).toBeNull();
    expect(detail.summaryPath).toBeNull();
  });
});

function snapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    runDir: "/runs/run",
    runId: "20260509-120000-view",
    state: {
      run_id: "20260509-120000-view",
      status: "done",
      attempt: 1,
      plan_attempt: 1
    },
    input: "# View model task\n",
    artifactsDir: "/runs/run/artifacts",
    artifactFiles: [],
    artifactPaths: [],
    knownArtifacts: {
      requirements: null,
      research: null,
      plan: null,
      planMarkdown: null,
      planReviews: [],
      executionPolicies: [],
      implementations: [],
      verifications: [],
      reviews: [],
      lanePlan: null,
      laneEvaluation: null,
      integration: null,
      finalVerification: null,
      finalReview: null,
      laneArtifacts: []
    },
    artifactAvailability: emptyAvailability(),
    latest: {
      requirements: null,
      plan: null,
      verification: null,
      review: null
    },
    finalPatchPath: "/runs/run/final.patch",
    finalPatchExists: false,
    summaryPath: "/runs/run/summary.md",
    summaryExists: false,
    ...overrides
  };
}

function emptyAvailability(): RunSnapshot["artifactAvailability"] {
  return {
    requirements: false,
    research: false,
    plan: false,
    planMarkdown: false,
    planReviews: 0,
    executionPolicies: 0,
    implementations: 0,
    verifications: 0,
    reviews: 0,
    lanePlan: false,
    laneEvaluation: false,
    integration: false,
    finalVerification: false,
    finalReview: false,
    laneArtifacts: 0
  };
}

function observed(eventValue: AgentLoopEvent, index: number): ObservedRunEvent {
  return {
    index,
    cursor: { nextLine: index, byteOffset: index * 100 },
    event: eventValue,
    raw: JSON.stringify(eventValue)
  };
}

function event(overrides: Partial<AgentLoopEvent>): AgentLoopEvent {
  return {
    timestamp: "2026-05-09T00:00:00.000Z",
    level: "info",
    type: "phase.started",
    run_id: "20260509-120000-view",
    message: "event",
    ...overrides
  };
}

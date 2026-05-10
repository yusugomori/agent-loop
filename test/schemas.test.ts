import { describe, expect, it } from "vitest";
import {
  ExecutionPolicySchema,
  ImplementationPlanSchema,
  ImplementationReportSchema,
  IntegrationReportSchema,
  LaneEvaluationSchema,
  LanePlanSchema,
  PlanReviewDecisionSchema,
  RequirementSpecSchema,
  ResearchBriefSchema,
  ReviewDecisionSchema,
  VerificationReportSchema,
  validateJson
} from "../src/schemas/index.js";

describe("schemas", () => {
  const cases = [
    {
      name: "RequirementSpec",
      schema: RequirementSpecSchema,
      valid: {
        title: "Add agent loop",
        summary: "Build the orchestrator.",
        goals: ["run locally"],
        non_goals: ["cloud service"],
        acceptance_criteria: [{ id: "AC-1", description: "CLI runs" }],
        constraints: ["local only"],
        test_commands: ["npm test"],
        risk: "low",
        open_questions: []
      },
      invalid: {
        title: "Add agent loop",
        summary: "Build the orchestrator.",
        goals: [],
        non_goals: [],
        acceptance_criteria: [],
        constraints: [],
        test_commands: [],
        risk: "urgent",
        open_questions: []
      }
    },
    {
      name: "ResearchBrief",
      schema: ResearchBriefSchema,
      valid: {
        subagent_effective_count: 1,
        subagent_roles: [
          {
            role_id: "implementation-surfaces",
            role_label: "Implementation surfaces",
            summary: "Checked CLI entrypoints.",
            coverage_status: "used",
            key_files: ["src/cli.ts"],
            gaps: []
          }
        ],
        relevant_files: [{ path: "src/cli.ts", reason: "entrypoint" }],
        existing_patterns: ["strict ESM"],
        planning_inputs: ["use built-ins"],
        test_commands: ["npm test"],
        risks: [],
        unknowns: []
      },
      invalid: {
        relevant_files: [{ path: "", reason: "entrypoint" }],
        existing_patterns: [],
        planning_inputs: [],
        test_commands: [],
        risks: [],
        unknowns: []
      }
    },
    {
      name: "ImplementationPlan",
      schema: ImplementationPlanSchema,
      valid: {
        title: "Agent loop",
        overview: "Implement in phases.",
        current_state: ["CLI scaffold"],
        desired_end_state: ["Loop runs"],
        out_of_scope: [],
        phases: [
          {
            id: "P1",
            title: "Scaffold",
            changes_required: [{ file: "src/cli.ts", changes: "add command" }],
            automated_verification: ["npm test"],
            manual_verification: [],
            success_criteria: ["works"]
          }
        ],
        risks: [],
        open_questions: [],
        markdown: "# Agent loop\n"
      },
      invalid: {
        title: "Agent loop",
        overview: "Implement in phases.",
        current_state: [],
        desired_end_state: [],
        out_of_scope: [],
        phases: [],
        risks: [],
        open_questions: [],
        markdown: "# Agent loop\n"
      }
    },
    {
      name: "PlanReviewDecision",
      schema: PlanReviewDecisionSchema,
      valid: {
        verdict: "approved",
        summary: "Ready",
        findings: [],
        next_action: "implement"
      },
      invalid: {
        verdict: "approved",
        summary: "Ready",
        findings: [{ severity: "severe", issue: "bad", required_change: null }],
        next_action: "implement"
      }
    },
    {
      name: "ExecutionPolicy",
      schema: ExecutionPolicySchema,
      valid: {
        implementer_turn_mode: "single_turn",
        context_strategy: "full_plan",
        max_phase_attempts: 2,
        reason: "Small plan"
      },
      invalid: {
        implementer_turn_mode: "split",
        context_strategy: "full_plan",
        max_phase_attempts: 0,
        reason: "Small plan"
      }
    },
    {
      name: "ImplementationReport",
      schema: ImplementationReportSchema,
      valid: {
        summary: "Done",
        completed_plan_items: ["P1"],
        changed_files: ["src/cli.ts"],
        acceptance_criteria_status: [{ id: "AC-1", status: "implemented", evidence: null }],
        commands_run: [{ command: "npm test", exit_code: 0 }],
        known_issues: [],
        needs_research: false
      },
      invalid: {
        summary: "Done",
        completed_plan_items: [],
        changed_files: [],
        acceptance_criteria_status: [{ id: "AC-1", status: "done", evidence: null }],
        commands_run: [],
        known_issues: [],
        needs_research: false
      }
    },
    {
      name: "VerificationReport",
      schema: VerificationReportSchema,
      valid: {
        ok: true,
        commands: [{ command: "npm test", exit_code: 0, stdout: "", stderr: "" }],
        command_sources: [{ command: "npm test", source: "cli", reason: "CLI --test command" }],
        command_policy_results: [],
        failed_commands: [],
        diff_stats: { files_changed: 1, insertions: 10, deletions: 1 },
        risk_flags: [],
        blocking_risk_flags: [],
        nonblocking_risk_flags: [],
        risk_findings: [],
        manual_verification_results: []
      },
      invalid: {
        ok: true,
        commands: [],
        command_sources: [],
        command_policy_results: [],
        failed_commands: [],
        diff_stats: { files_changed: -1, insertions: 10, deletions: 1 },
        risk_flags: [],
        blocking_risk_flags: [],
        nonblocking_risk_flags: [],
        risk_findings: [],
        manual_verification_results: []
      }
    },
    {
      name: "ReviewDecision",
      schema: ReviewDecisionSchema,
      valid: {
        verdict: "approved",
        summary: "Good",
        subreview_effective_count: 0,
        subreviews: [],
        blockers: [],
        missing_tests: [],
        next_instructions_for_implementer: []
      },
      invalid: {
        verdict: "retry",
        summary: "Good",
        subreview_effective_count: 0,
        subreviews: [],
        blockers: [],
        missing_tests: [],
        next_instructions_for_implementer: []
      }
    },
    {
      name: "LanePlan",
      schema: LanePlanSchema,
      valid: {
        mode: "workstream",
        lane_count: 2,
        lanes: [
          {
            lane_id: "workstream-1",
            title: "Config",
            summary: "Add config defaults.",
            owned_files: ["src/config.ts"],
            allowed_touch_points: ["test/config.test.ts"],
            dependencies: [],
            optional: false,
            acceptance_criteria_slice: ["Config supports lane count"],
            verification_hints: ["npm test -- test/config.test.ts"],
            conflict_risks: []
          },
          {
            lane_id: "workstream-2",
            title: "Schemas",
            summary: "Add lane schemas.",
            owned_files: ["src/schemas/LanePlan.ts"],
            allowed_touch_points: ["test/schemas.test.ts"],
            dependencies: ["workstream-1"],
            optional: false,
            acceptance_criteria_slice: ["Schemas validate outputs"],
            verification_hints: ["npm test -- test/schemas.test.ts"],
            conflict_risks: []
          }
        ]
      },
      invalid: {
        mode: "candidate",
        lane_count: 0,
        lanes: []
      }
    },
    {
      name: "LaneEvaluation",
      schema: LaneEvaluationSchema,
      valid: {
        lane_count: 1,
        lanes: [
          {
            lane_id: "workstream-1",
            status: "passed",
            attempts: 1,
            patch_artifact: "lanes/workstream-1/patch.diff",
            summary: "Lane passed.",
            changed_files: ["src/config.ts"],
            unresolved_concerns: []
          }
        ],
        integration_inputs: ["lanes/workstream-1/patch.diff"],
        unresolved_risks: []
      },
      invalid: {
        lane_count: 1,
        lanes: [
          {
            lane_id: "workstream-1",
            status: "ready",
            attempts: 1,
            patch_artifact: null,
            summary: "Lane passed.",
            changed_files: [],
            unresolved_concerns: []
          }
        ],
        integration_inputs: [],
        unresolved_risks: []
      }
    },
    {
      name: "IntegrationReport",
      schema: IntegrationReportSchema,
      valid: {
        status: "integrated",
        summary: "Applied all lane patches.",
        applied_lanes: ["workstream-1"],
        skipped_lanes: [],
        conflicts: [],
        changed_files: ["src/config.ts"],
        commands_run: [{ command: "npm test", exit_code: 0 }],
        remaining_issues: []
      },
      invalid: {
        status: "partial",
        summary: "Applied all lane patches.",
        applied_lanes: [],
        skipped_lanes: [],
        conflicts: [],
        changed_files: [],
        commands_run: [],
        remaining_issues: []
      }
    }
  ];

  it.each(cases)("validates valid and invalid $name fixtures", ({ schema, valid, invalid }) => {
    expect(validateJson(schema, valid)).toEqual(valid);
    expect(() => validateJson(schema, invalid)).toThrow(/JSON schema validation failed/);
  });

  it("validates manual verification result variants", () => {
    const base = {
      ok: true,
      commands: [],
      command_sources: [],
      command_policy_results: [],
      failed_commands: [],
      diff_stats: { files_changed: 0, insertions: 0, deletions: 0 },
      risk_flags: [],
      blocking_risk_flags: [],
      nonblocking_risk_flags: [],
      risk_findings: []
    };
    const substituted = {
      phase_id: "P1",
      phase_title: "Scaffold",
      instruction: 'Confirm README.md contains "Hello".',
      status: "substituted",
      command: "rg -q --fixed-strings -- Hello README.md",
      exit_code: 0,
      evidence: "Matched expected text.",
      reason: "Substituted with fixed-string search."
    };
    const unresolved = {
      phase_id: "P2",
      phase_title: "Manual review",
      instruction: "Confirm the UI looks correct.",
      status: "unresolved",
      command: null,
      exit_code: null,
      evidence: null,
      reason: "No deterministic substitute is available."
    };

    expect(
      validateJson(VerificationReportSchema, {
        ...base,
        manual_verification_results: [substituted]
      })
    ).toMatchObject({ manual_verification_results: [substituted] });
    expect(
      validateJson(VerificationReportSchema, {
        ...base,
        manual_verification_results: [unresolved]
      })
    ).toMatchObject({ manual_verification_results: [unresolved] });
    expect(() =>
      validateJson(VerificationReportSchema, {
        ...base,
        manual_verification_results: [{ ...substituted, status: "skipped" }]
      })
    ).toThrow(/JSON schema validation failed/);
    expect(() =>
      validateJson(VerificationReportSchema, {
        ...base,
        manual_verification_results: [{ ...unresolved, extra: true }]
      })
    ).toThrow(/JSON schema validation failed/);
  });

  it("validates command policy result variants", () => {
    const base = {
      ok: true,
      commands: [],
      command_sources: [],
      failed_commands: [],
      diff_stats: { files_changed: 0, insertions: 0, deletions: 0 },
      risk_flags: [],
      blocking_risk_flags: [],
      nonblocking_risk_flags: [],
      risk_findings: [],
      manual_verification_results: []
    };
    const accepted = {
      source: "cli",
      original_command: "npm test",
      command: "npm test",
      action: "accepted",
      reason: "User-provided command.",
      blocking: false
    };
    const normalized = {
      source: "plan",
      original_command: "rg -q --fixed-strings -- Hello README.md",
      command: "node -e 'check' -- contains Hello README.md",
      action: "normalized",
      reason: "Portable fixed-string file check substituted for rg.",
      blocking: false
    };
    const rejected = {
      source: "research",
      original_command: "jq . package.json",
      command: null,
      action: "rejected",
      reason: "Inspection-only command is not automated verification.",
      blocking: true
    };

    expect(
      validateJson(VerificationReportSchema, {
        ...base,
        command_policy_results: [accepted, normalized, rejected]
      })
    ).toMatchObject({ command_policy_results: [accepted, normalized, rejected] });
    expect(() =>
      validateJson(VerificationReportSchema, {
        ...base,
        command_policy_results: [{ ...accepted, action: "skipped" }]
      })
    ).toThrow(/JSON schema validation failed/);
    expect(() =>
      validateJson(VerificationReportSchema, {
        ...base,
        command_policy_results: [{ ...accepted, extra: true }]
      })
    ).toThrow(/JSON schema validation failed/);
  });

  it.each(cases)("keeps $name compatible with strict structured output", ({ schema }) => {
    expectStrictObjectRequirements(schema);
  });
});

function expectStrictObjectRequirements(schema: unknown, path = "$"): void {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return;
  }

  const node = schema as {
    type?: unknown;
    properties?: Record<string, unknown>;
    required?: unknown;
    items?: unknown;
  };
  const isObjectSchema =
    node.type === "object" || (Array.isArray(node.type) && node.type.includes("object"));

  if (isObjectSchema && node.properties) {
    const required = Array.isArray(node.required) ? node.required : [];
    expect(new Set(required), `${path}.required`).toEqual(new Set(Object.keys(node.properties)));
  }

  for (const [key, child] of Object.entries(node.properties ?? {})) {
    expectStrictObjectRequirements(child, `${path}.properties.${key}`);
  }

  if (node.items) {
    expectStrictObjectRequirements(node.items, `${path}.items`);
  }
}

import { describe, expect, it } from "vitest";
import type { ImplementationPlan } from "../src/schemas/index.js";
import {
  createLanePlanningHints,
  resolveLanePlanningTarget
} from "../src/workflow/lanePlanning.js";

describe("resolveLanePlanningTarget", () => {
  it("uses one lane for one-file plans", () => {
    const target = targetFor(["README.md"], 2, 3);

    expect(target).toMatchObject({
      requested_lane_count: 2,
      effective_lane_count: 1,
      reason: "approved plan mentions zero or one implementation file"
    });
  });

  it("keeps two lanes for two independent file scopes", () => {
    const target = targetFor(["src/config.ts", "test/config.test.ts"], 2, 3);

    expect(target.effective_lane_count).toBe(2);
  });

  it("collapses fewer files in a shared scope below the requested lane count", () => {
    const target = targetFor(["src/config.ts", "src/config.schema.ts"], 3, 3);

    expect(target).toMatchObject({
      effective_lane_count: 1,
      reason: "approved plan files belong to one owned scope"
    });
  });

  it("caps requested lanes by max_lane_count", () => {
    const target = targetFor(["src/a.ts", "test/a.test.ts", "docs/a.md", "scripts/a.ts"], 4, 3);

    expect(target).toMatchObject({
      requested_lane_count: 4,
      effective_lane_count: 3,
      reason: "requested lane count capped by implementation.max_lane_count"
    });
  });
});

function targetFor(files: string[], requestedLaneCount: number, maxLaneCount: number) {
  const plan = implementationPlan(files);
  const hints = createLanePlanningHints({
    requirements: {
      title: "Test",
      summary: "Test",
      goals: [],
      non_goals: [],
      acceptance_criteria: [{ id: "AC-1", description: "ok" }],
      constraints: [],
      test_commands: [],
      risk: "low",
      open_questions: []
    },
    plan
  });
  return resolveLanePlanningTarget({
    requestedLaneCount,
    maxLaneCount,
    hints,
    plan
  });
}

function implementationPlan(files: string[]): ImplementationPlan {
  return {
    title: "Plan",
    overview: "Plan",
    current_state: [],
    desired_end_state: [],
    out_of_scope: [],
    phases: [
      {
        id: "P1",
        title: "Change files",
        changes_required: files.map((file) => ({ file, changes: "change" })),
        automated_verification: [],
        manual_verification: [],
        success_criteria: []
      }
    ],
    risks: [],
    open_questions: [],
    markdown: "# Plan\n"
  };
}

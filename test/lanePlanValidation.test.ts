import { describe, expect, it } from "vitest";
import type { AgentLoopConfig } from "../src/config.js";
import type { LanePlan } from "../src/schemas/index.js";
import { validateLanePlan } from "../src/workflow/lanePlanValidation.js";

const config = {
  implementation: {
    lane_count: 2,
    max_lane_count: 3,
    max_lane_attempts: 2,
    max_allowed_touch_points_per_lane: 2
  }
} satisfies Pick<AgentLoopConfig, "implementation">;

describe("validateLanePlan", () => {
  it("accepts a bounded workstream lane plan", () => {
    const lanePlan = validLanePlan();

    expect(validateLanePlan(lanePlan, config)).toBe(lanePlan);
  });

  it("rejects overlapping owned files", () => {
    const lanePlan = validLanePlan();
    lanePlan.lanes[1].owned_files = ["./src/config.ts"];

    expect(() => validateLanePlan(lanePlan, config)).toThrow(/owned by both/);
  });

  it("rejects non-sequential lane ids", () => {
    const lanePlan = validLanePlan();
    lanePlan.lanes[1].lane_id = "workstream-3";

    expect(() => validateLanePlan(lanePlan, config)).toThrow(/id must be workstream-2/);
  });

  it("rejects invalid dependencies and cycles", () => {
    const unknownDependency = validLanePlan();
    unknownDependency.lanes[1].dependencies = ["workstream-9"];

    expect(() => validateLanePlan(unknownDependency, config)).toThrow(/unknown lane/);

    const cycle = validLanePlan();
    cycle.lanes[0].dependencies = ["workstream-2"];

    expect(() => validateLanePlan(cycle, config)).toThrow(/cycle/);
  });

  it("rejects too many allowed touch points", () => {
    const lanePlan = validLanePlan();
    lanePlan.lanes[0].allowed_touch_points = [
      "test/config.test.ts",
      "test/schemas.test.ts",
      "test/workflow.test.ts"
    ];

    expect(() => validateLanePlan(lanePlan, config)).toThrow(/allowed_touch_points/);
  });

  it("rejects paths outside the repository and agent-loop internals", () => {
    const parentDirectory = validLanePlan();
    parentDirectory.lanes[0].owned_files = ["../src/config.ts"];

    expect(() => validateLanePlan(parentDirectory, config)).toThrow(/parent directory/);

    const agentLoopInternal = validLanePlan();
    agentLoopInternal.lanes[0].owned_files = [".agent-loop/runs/current/state.json"];

    expect(() => validateLanePlan(agentLoopInternal, config)).toThrow(/must not include/);
  });
});

function validLanePlan(): LanePlan {
  return {
    mode: "workstream",
    lane_count: 2,
    lanes: [
      {
        lane_id: "workstream-1",
        title: "Config",
        summary: "Add config support.",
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
        summary: "Add schema support.",
        owned_files: ["src/schemas/LanePlan.ts"],
        allowed_touch_points: ["test/schemas.test.ts"],
        dependencies: ["workstream-1"],
        optional: false,
        acceptance_criteria_slice: ["Schemas validate lane plan"],
        verification_hints: ["npm test -- test/schemas.test.ts"],
        conflict_risks: []
      }
    ]
  };
}

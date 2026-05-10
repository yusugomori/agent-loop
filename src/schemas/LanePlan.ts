export type LanePlan = {
  mode: "workstream";
  lane_count: number;
  lanes: Array<{
    lane_id: string;
    title: string;
    summary: string;
    owned_files: string[];
    allowed_touch_points: string[];
    dependencies: string[];
    optional: boolean;
    acceptance_criteria_slice: string[];
    verification_hints: string[];
    conflict_risks: string[];
  }>;
};

export const LanePlanSchema = {
  type: "object",
  additionalProperties: false,
  required: ["mode", "lane_count", "lanes"],
  properties: {
    mode: { enum: ["workstream"] },
    lane_count: { type: "integer", minimum: 1 },
    lanes: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "lane_id",
          "title",
          "summary",
          "owned_files",
          "allowed_touch_points",
          "dependencies",
          "optional",
          "acceptance_criteria_slice",
          "verification_hints",
          "conflict_risks"
        ],
        properties: {
          lane_id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1 },
          summary: { type: "string" },
          owned_files: { type: "array", items: { type: "string" } },
          allowed_touch_points: { type: "array", items: { type: "string" } },
          dependencies: { type: "array", items: { type: "string" } },
          optional: { type: "boolean" },
          acceptance_criteria_slice: { type: "array", items: { type: "string" } },
          verification_hints: { type: "array", items: { type: "string" } },
          conflict_risks: { type: "array", items: { type: "string" } }
        }
      }
    }
  }
} as const;

export type LaneEvaluation = {
  lane_count: number;
  lanes: Array<{
    lane_id: string;
    status: "passed" | "failed" | "skipped";
    attempts: number;
    patch_artifact: string | null;
    summary: string;
    changed_files: string[];
    unresolved_concerns: string[];
  }>;
  integration_inputs: string[];
  unresolved_risks: string[];
};

export const LaneEvaluationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["lane_count", "lanes", "integration_inputs", "unresolved_risks"],
  properties: {
    lane_count: { type: "integer", minimum: 0 },
    lanes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "lane_id",
          "status",
          "attempts",
          "patch_artifact",
          "summary",
          "changed_files",
          "unresolved_concerns"
        ],
        properties: {
          lane_id: { type: "string", minLength: 1 },
          status: { enum: ["passed", "failed", "skipped"] },
          attempts: { type: "integer", minimum: 0 },
          patch_artifact: { type: ["string", "null"] },
          summary: { type: "string" },
          changed_files: { type: "array", items: { type: "string" } },
          unresolved_concerns: { type: "array", items: { type: "string" } }
        }
      }
    },
    integration_inputs: { type: "array", items: { type: "string" } },
    unresolved_risks: { type: "array", items: { type: "string" } }
  }
} as const;

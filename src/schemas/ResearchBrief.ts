export type ResearchBrief = {
  relevant_files: Array<{
    path: string;
    reason: string;
  }>;
  existing_patterns: string[];
  planning_inputs: string[];
  test_commands: string[];
  risks: string[];
  unknowns: string[];
  subagent_effective_count: number;
  subagent_roles: Array<{
    role_id: string;
    role_label: string;
    summary: string;
    coverage_status: "used" | "skipped" | "failed";
    key_files: string[];
    gaps: string[];
  }>;
};

export const ResearchBriefSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "relevant_files",
    "existing_patterns",
    "planning_inputs",
    "test_commands",
    "risks",
    "unknowns",
    "subagent_effective_count",
    "subagent_roles"
  ],
  properties: {
    relevant_files: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "reason"],
        properties: {
          path: { type: "string", minLength: 1 },
          reason: { type: "string" }
        }
      }
    },
    existing_patterns: { type: "array", items: { type: "string" } },
    planning_inputs: { type: "array", items: { type: "string" } },
    test_commands: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    unknowns: { type: "array", items: { type: "string" } },
    subagent_effective_count: { type: "integer", minimum: 0 },
    subagent_roles: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["role_id", "role_label", "summary", "coverage_status", "key_files", "gaps"],
        properties: {
          role_id: { type: "string", minLength: 1 },
          role_label: { type: "string", minLength: 1 },
          summary: { type: "string" },
          coverage_status: { enum: ["used", "skipped", "failed"] },
          key_files: { type: "array", items: { type: "string" } },
          gaps: { type: "array", items: { type: "string" } }
        }
      }
    }
  }
} as const;

export type Verdict =
  | "approved"
  | "changes_requested"
  | "needs_plan"
  | "needs_research"
  | "needs_requirements"
  | "stop";

export type ReviewDecision = {
  verdict: Verdict;
  summary: string;
  blockers: Array<{
    file: string | null;
    issue: string;
    required_fix: string;
  }>;
  missing_tests: string[];
  next_instructions_for_implementer: string[];
  subreview_effective_count: number;
  subreviews: Array<{
    role_id: string;
    role_label: string;
    summary: string;
    coverage_status: "used" | "skipped" | "failed";
    concerns: string[];
  }>;
};

export const ReviewDecisionSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "verdict",
    "summary",
    "blockers",
    "missing_tests",
    "next_instructions_for_implementer",
    "subreview_effective_count",
    "subreviews"
  ],
  properties: {
    verdict: {
      enum: [
        "approved",
        "changes_requested",
        "needs_plan",
        "needs_research",
        "needs_requirements",
        "stop"
      ]
    },
    summary: { type: "string" },
    blockers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["file", "issue", "required_fix"],
        properties: {
          file: { type: ["string", "null"] },
          issue: { type: "string", minLength: 1 },
          required_fix: { type: "string", minLength: 1 }
        }
      }
    },
    missing_tests: { type: "array", items: { type: "string" } },
    next_instructions_for_implementer: { type: "array", items: { type: "string" } },
    subreview_effective_count: { type: "integer", minimum: 0 },
    subreviews: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["role_id", "role_label", "summary", "coverage_status", "concerns"],
        properties: {
          role_id: { type: "string", minLength: 1 },
          role_label: { type: "string", minLength: 1 },
          summary: { type: "string" },
          coverage_status: { enum: ["used", "skipped", "failed"] },
          concerns: { type: "array", items: { type: "string" } }
        }
      }
    }
  }
} as const;

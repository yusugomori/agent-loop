export type PlanReviewDecision = {
  verdict: "approved" | "revise" | "stop";
  summary: string;
  findings: Array<{
    severity: "minor" | "major" | "critical";
    issue: string;
    required_change: string | null;
  }>;
  next_action: "implement" | "revise_plan" | "needs_research" | "stop";
};

export type ExecutionPolicy = {
  implementer_turn_mode: "single_turn" | "per_phase_turn";
  context_strategy: "full_plan" | "requirements_research_summary_current_phase_progress";
  max_phase_attempts: number;
  reason: string;
};

export const PlanReviewDecisionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "summary", "findings", "next_action"],
  properties: {
    verdict: { enum: ["approved", "revise", "stop"] },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "issue", "required_change"],
        properties: {
          severity: { enum: ["minor", "major", "critical"] },
          issue: { type: "string", minLength: 1 },
          required_change: { type: ["string", "null"] }
        }
      }
    },
    next_action: { enum: ["implement", "revise_plan", "needs_research", "stop"] }
  }
} as const;

export const ExecutionPolicySchema = {
  type: "object",
  additionalProperties: false,
  required: ["implementer_turn_mode", "context_strategy", "max_phase_attempts", "reason"],
  properties: {
    implementer_turn_mode: { enum: ["single_turn", "per_phase_turn"] },
    context_strategy: {
      enum: ["full_plan", "requirements_research_summary_current_phase_progress"]
    },
    max_phase_attempts: { type: "integer", minimum: 1 },
    reason: { type: "string" }
  }
} as const;

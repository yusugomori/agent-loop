export type ImplementationPlan = {
  title: string;
  overview: string;
  current_state: string[];
  desired_end_state: string[];
  out_of_scope: string[];
  phases: Array<{
    id: string;
    title: string;
    changes_required: Array<{
      file: string;
      changes: string;
    }>;
    automated_verification: string[];
    manual_verification: string[];
    success_criteria: string[];
  }>;
  risks: string[];
  open_questions: string[];
  markdown: string;
};

export const ImplementationPlanSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "overview",
    "current_state",
    "desired_end_state",
    "out_of_scope",
    "phases",
    "risks",
    "open_questions",
    "markdown"
  ],
  properties: {
    title: { type: "string", minLength: 1 },
    overview: { type: "string" },
    current_state: { type: "array", items: { type: "string" } },
    desired_end_state: { type: "array", items: { type: "string" } },
    out_of_scope: { type: "array", items: { type: "string" } },
    phases: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "title",
          "changes_required",
          "automated_verification",
          "manual_verification",
          "success_criteria"
        ],
        properties: {
          id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1 },
          changes_required: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["file", "changes"],
              properties: {
                file: { type: "string", minLength: 1 },
                changes: { type: "string", minLength: 1 }
              }
            }
          },
          automated_verification: { type: "array", items: { type: "string" } },
          manual_verification: { type: "array", items: { type: "string" } },
          success_criteria: { type: "array", items: { type: "string" } }
        }
      }
    },
    risks: { type: "array", items: { type: "string" } },
    open_questions: { type: "array", items: { type: "string" } },
    markdown: { type: "string" }
  }
} as const;

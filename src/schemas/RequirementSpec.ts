export type RequirementSpec = {
  title: string;
  summary: string;
  goals: string[];
  non_goals: string[];
  acceptance_criteria: Array<{
    id: string;
    description: string;
  }>;
  constraints: string[];
  test_commands: string[];
  risk: "low" | "medium" | "high";
  open_questions: string[];
};

export const RequirementSpecSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "summary",
    "goals",
    "non_goals",
    "acceptance_criteria",
    "constraints",
    "test_commands",
    "risk",
    "open_questions"
  ],
  properties: {
    title: { type: "string", minLength: 1 },
    summary: { type: "string" },
    goals: { type: "array", items: { type: "string" } },
    non_goals: { type: "array", items: { type: "string" } },
    acceptance_criteria: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "description"],
        properties: {
          id: { type: "string", minLength: 1 },
          description: { type: "string", minLength: 1 }
        }
      }
    },
    constraints: { type: "array", items: { type: "string" } },
    test_commands: { type: "array", items: { type: "string" } },
    risk: { enum: ["low", "medium", "high"] },
    open_questions: { type: "array", items: { type: "string" } }
  }
} as const;

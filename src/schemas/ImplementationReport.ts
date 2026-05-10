export type ImplementationReport = {
  summary: string;
  completed_plan_items: string[];
  changed_files: string[];
  acceptance_criteria_status: Array<{
    id: string;
    status: "implemented" | "partial" | "not_implemented";
    evidence: string | null;
  }>;
  commands_run: Array<{
    command: string;
    exit_code: number | null;
  }>;
  known_issues: string[];
  needs_research: boolean;
};

export const ImplementationReportSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "summary",
    "completed_plan_items",
    "changed_files",
    "acceptance_criteria_status",
    "commands_run",
    "known_issues",
    "needs_research"
  ],
  properties: {
    summary: { type: "string" },
    completed_plan_items: { type: "array", items: { type: "string" } },
    changed_files: { type: "array", items: { type: "string" } },
    acceptance_criteria_status: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "status", "evidence"],
        properties: {
          id: { type: "string", minLength: 1 },
          status: { enum: ["implemented", "partial", "not_implemented"] },
          evidence: { type: ["string", "null"] }
        }
      }
    },
    commands_run: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["command", "exit_code"],
        properties: {
          command: { type: "string", minLength: 1 },
          exit_code: { type: ["integer", "null"] }
        }
      }
    },
    known_issues: { type: "array", items: { type: "string" } },
    needs_research: { type: "boolean" }
  }
} as const;

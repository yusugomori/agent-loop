export type IntegrationReport = {
  status: "integrated" | "failed";
  summary: string;
  applied_lanes: string[];
  skipped_lanes: string[];
  conflicts: Array<{
    lane_id: string | null;
    file: string | null;
    issue: string;
    resolution: string | null;
  }>;
  changed_files: string[];
  commands_run: Array<{
    command: string;
    exit_code: number | null;
  }>;
  remaining_issues: string[];
};

export const IntegrationReportSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "status",
    "summary",
    "applied_lanes",
    "skipped_lanes",
    "conflicts",
    "changed_files",
    "commands_run",
    "remaining_issues"
  ],
  properties: {
    status: { enum: ["integrated", "failed"] },
    summary: { type: "string" },
    applied_lanes: { type: "array", items: { type: "string" } },
    skipped_lanes: { type: "array", items: { type: "string" } },
    conflicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["lane_id", "file", "issue", "resolution"],
        properties: {
          lane_id: { type: ["string", "null"] },
          file: { type: ["string", "null"] },
          issue: { type: "string", minLength: 1 },
          resolution: { type: ["string", "null"] }
        }
      }
    },
    changed_files: { type: "array", items: { type: "string" } },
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
    remaining_issues: { type: "array", items: { type: "string" } }
  }
} as const;

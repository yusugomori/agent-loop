export type ManualVerificationResult = {
  phase_id: string;
  phase_title: string;
  instruction: string;
  status: "substituted" | "failed_substitute" | "unresolved";
  command: string | null;
  exit_code: number | null;
  evidence: string | null;
  reason: string;
};

export type VerificationCommandPolicyResult = {
  source: string;
  original_command: string;
  command: string | null;
  action: "accepted" | "normalized" | "rejected";
  reason: string;
  blocking: boolean;
};

export type VerificationReport = {
  ok: boolean;
  commands: Array<{
    command: string;
    exit_code: number;
    stdout: string;
    stderr: string;
  }>;
  command_sources: Array<{
    command: string;
    source: string;
    reason: string;
  }>;
  command_policy_results: VerificationCommandPolicyResult[];
  failed_commands: string[];
  diff_stats: {
    files_changed: number;
    insertions: number;
    deletions: number;
  };
  risk_flags: string[];
  blocking_risk_flags: string[];
  nonblocking_risk_flags: string[];
  risk_findings: Array<{
    flag: string;
    path: string | null;
    reason: string;
    blocking: boolean;
  }>;
  manual_verification_results: ManualVerificationResult[];
};

export const VerificationReportSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "ok",
    "commands",
    "command_sources",
    "command_policy_results",
    "failed_commands",
    "diff_stats",
    "risk_flags",
    "blocking_risk_flags",
    "nonblocking_risk_flags",
    "risk_findings",
    "manual_verification_results"
  ],
  properties: {
    ok: { type: "boolean" },
    commands: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["command", "exit_code", "stdout", "stderr"],
        properties: {
          command: { type: "string", minLength: 1 },
          exit_code: { type: "integer" },
          stdout: { type: "string" },
          stderr: { type: "string" }
        }
      }
    },
    command_sources: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["command", "source", "reason"],
        properties: {
          command: { type: "string", minLength: 1 },
          source: { type: "string", minLength: 1 },
          reason: { type: "string", minLength: 1 }
        }
      }
    },
    command_policy_results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["source", "original_command", "command", "action", "reason", "blocking"],
        properties: {
          source: { type: "string", minLength: 1 },
          original_command: { type: "string", minLength: 1 },
          command: { type: ["string", "null"] },
          action: {
            type: "string",
            enum: ["accepted", "normalized", "rejected"]
          },
          reason: { type: "string", minLength: 1 },
          blocking: { type: "boolean" }
        }
      }
    },
    failed_commands: { type: "array", items: { type: "string" } },
    diff_stats: {
      type: "object",
      additionalProperties: false,
      required: ["files_changed", "insertions", "deletions"],
      properties: {
        files_changed: { type: "integer", minimum: 0 },
        insertions: { type: "integer", minimum: 0 },
        deletions: { type: "integer", minimum: 0 }
      }
    },
    risk_flags: { type: "array", items: { type: "string" } },
    blocking_risk_flags: { type: "array", items: { type: "string" } },
    nonblocking_risk_flags: { type: "array", items: { type: "string" } },
    risk_findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["flag", "path", "reason", "blocking"],
        properties: {
          flag: { type: "string", minLength: 1 },
          path: { type: ["string", "null"] },
          reason: { type: "string", minLength: 1 },
          blocking: { type: "boolean" }
        }
      }
    },
    manual_verification_results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "phase_id",
          "phase_title",
          "instruction",
          "status",
          "command",
          "exit_code",
          "evidence",
          "reason"
        ],
        properties: {
          phase_id: { type: "string", minLength: 1 },
          phase_title: { type: "string", minLength: 1 },
          instruction: { type: "string", minLength: 1 },
          status: {
            type: "string",
            enum: ["substituted", "failed_substitute", "unresolved"]
          },
          command: { type: ["string", "null"] },
          exit_code: { type: ["integer", "null"] },
          evidence: { type: ["string", "null"] },
          reason: { type: "string", minLength: 1 }
        }
      }
    }
  }
} as const;

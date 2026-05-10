import type { LanePlan } from "../schemas/index.js";
import { classifyLaneVerificationHints } from "../workflow/laneVerificationHints.js";
import { evaluateVerifierCommandPolicy } from "./commandPolicy.js";

export type LaneVerificationPolicyResult = {
  lane_id: string;
  hint: string;
  executable: boolean;
  original_command: string | null;
  command: string | null;
  action: "accepted" | "normalized" | "rejected" | "ignored";
  reason: string;
  blocking: boolean;
};

export type LaneVerificationPolicyReport = {
  ok: boolean;
  results: LaneVerificationPolicyResult[];
  rejected_count: number;
};

export async function evaluateLaneVerificationPolicy(input: {
  cwd: string;
  lanePlan: LanePlan;
}): Promise<LaneVerificationPolicyReport> {
  const results: LaneVerificationPolicyResult[] = [];

  for (const lane of input.lanePlan.lanes) {
    for (const selection of classifyLaneVerificationHints(lane.verification_hints)) {
      if (!selection.executable) {
        results.push({
          lane_id: lane.lane_id,
          hint: selection.hint,
          executable: false,
          original_command: null,
          command: null,
          action: "ignored",
          reason: selection.reason,
          blocking: false
        });
        continue;
      }

      const decision = await evaluateVerifierCommandPolicy({
        cwd: input.cwd,
        source: "lane",
        command: selection.hint
      });
      results.push({
        lane_id: lane.lane_id,
        hint: selection.hint,
        executable: true,
        original_command: selection.hint,
        command: decision.command,
        action: decision.action,
        reason: decision.reason,
        blocking: decision.blocking
      });
    }
  }

  const rejectedCount = results.filter((result) => result.action === "rejected").length;
  return {
    ok: rejectedCount === 0,
    results,
    rejected_count: rejectedCount
  };
}

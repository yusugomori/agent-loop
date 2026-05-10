import type { ImplementationPlan } from "../schemas/index.js";
import { evaluateVerifierCommandPolicy } from "./commandPolicy.js";

export type PlanVerificationPolicyResult = {
  phase_id: string;
  phase_title: string;
  command: string;
  action: "accepted" | "normalized" | "rejected";
  reason: string;
};

export async function evaluatePlanVerificationPolicy(input: {
  cwd: string;
  plan: ImplementationPlan;
}): Promise<PlanVerificationPolicyResult[]> {
  const results: PlanVerificationPolicyResult[] = [];

  for (const phase of input.plan.phases) {
    for (const command of phase.automated_verification
      .map((value) => value.trim())
      .filter(Boolean)) {
      const decision = await evaluateVerifierCommandPolicy({
        cwd: input.cwd,
        source: "plan",
        command
      });
      results.push({
        phase_id: phase.id,
        phase_title: phase.title,
        command,
        action: decision.action,
        reason: decision.reason
      });
    }
  }

  return results;
}

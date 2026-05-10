import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { ExecutionPolicy, ImplementationPlan } from "../schemas/index.js";

export function createExecutionPolicy(plan: ImplementationPlan): ExecutionPolicy {
  const multiPhase = plan.phases.length > 1;
  return {
    implementer_turn_mode: multiPhase ? "per_phase_turn" : "single_turn",
    context_strategy: multiPhase
      ? "requirements_research_summary_current_phase_progress"
      : "full_plan",
    max_phase_attempts: 2,
    reason: multiPhase
      ? "The plan has multiple phases, so implementation should preserve context per phase."
      : "The plan has a single phase, so one implementer turn can receive the full plan."
  };
}

export async function persistExecutionPolicy(
  store: ArtifactStore,
  policy: ExecutionPolicy,
  suffix: string
): Promise<void> {
  await store.writeJsonArtifact(`execution-policy-${suffix}`, policy);
}

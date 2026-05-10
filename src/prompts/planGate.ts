import type { ImplementationPlan, RequirementSpec, ResearchBrief } from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildPlanGatePrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: "Plan Gate Phase",
    jsonOnly: true,
    instructions: [
      "Review the plan for implementability, missing context, and risk.",
      "Do not reject or split solely because the plan is large; execution policy handles turn granularity.",
      "Automated verification should use repo-native test/typecheck/lint commands or deterministic command forms supported by verifier policy.",
      "Move pure file/text inspection into manual_verification when a portable deterministic substitute can provide evidence later.",
      "Deterministic verifier command preflight is authoritative if it rejects an automated verification command."
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      { name: "plan.json", value: input.plan }
    ]
  });
}

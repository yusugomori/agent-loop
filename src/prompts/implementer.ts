import type {
  ExecutionPolicy,
  ImplementationPlan,
  RequirementSpec,
  ResearchBrief,
  ReviewDecision
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildImplementerPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  executionPolicy: ExecutionPolicy;
  attempt: number;
  previousReview?: ReviewDecision;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: `Implementation Attempt ${input.attempt}`,
    jsonOnly: true,
    instructions: [
      "Modify repository files only as required by the current plan and review instructions.",
      "Do not commit, push, or create PRs.",
      "Follow the execution-policy artifact exactly."
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      { name: "plan.json", value: input.plan },
      { name: "execution-policy.json", value: input.executionPolicy },
      ...(input.previousReview
        ? [{ name: "previous review.json", value: input.previousReview }]
        : [])
    ]
  });
}

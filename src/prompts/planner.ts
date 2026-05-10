import type {
  ImplementationPlan,
  PlanReviewDecision,
  RequirementSpec,
  ResearchBrief,
  ReviewDecision
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildPlannerPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  previousPlan?: ImplementationPlan;
  previousPlanReview?: PlanReviewDecision;
  previousReview?: ReviewDecision;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: "Planning Phase",
    jsonOnly: true,
    instructions: [
      "Create or revise the implementation plan artifact for this run.",
      "Write the plan as an artifact, not under docs/plans/.",
      "Do not split the plan or send it back to a human because of size."
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      ...(input.previousPlan ? [{ name: "previous plan.json", value: input.previousPlan }] : []),
      ...(input.previousPlanReview
        ? [{ name: "previous plan review.json", value: input.previousPlanReview }]
        : []),
      ...(input.previousReview
        ? [{ name: "previous review.json", value: input.previousReview }]
        : [])
    ]
  });
}

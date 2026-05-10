import type {
  ExecutionPolicy,
  ImplementationPlan,
  LanePlan,
  RequirementSpec,
  ResearchBrief,
  ReviewDecision
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildLaneImplementerPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  executionPolicy: ExecutionPolicy;
  lanePlan: LanePlan;
  lane: LanePlan["lanes"][number];
  attempt: number;
  previousReview?: ReviewDecision;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: `Lane Implementation ${input.lane.lane_id} Attempt ${input.attempt}`,
    jsonOnly: true,
    instructions: [
      "Implement only the assigned workstream lane from the canonical plan.",
      "Modify only files listed in lane.owned_files or lane.allowed_touch_points.",
      "Do not implement other lanes.",
      "Do not commit, push, create PRs, or edit .agent-loop internals.",
      "Return a normal ImplementationReport with explicit changed_files."
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      { name: "plan.json", value: input.plan },
      { name: "execution-policy.json", value: input.executionPolicy },
      { name: "lane-plan.json", value: input.lanePlan },
      { name: "lane.json", value: input.lane },
      ...(input.previousReview
        ? [{ name: "previous lane review.json", value: input.previousReview }]
        : [])
    ]
  });
}

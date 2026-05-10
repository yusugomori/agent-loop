import type { AgentLoopConfig } from "../config.js";
import type {
  ImplementationPlan,
  LanePlan,
  RequirementSpec,
  ResearchBrief
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import type { LaneVerificationPolicyReport } from "../verifier/laneVerificationPolicy.js";
import type { LanePlanningHints, LanePlanningTarget } from "../workflow/lanePlanning.js";
import { buildPhasePrompt } from "./common.js";

export function buildLanePlannerPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  hints: LanePlanningHints;
  target: LanePlanningTarget;
  implementation: AgentLoopConfig["implementation"];
  previousLanePlan?: LanePlan;
  laneVerificationPolicy?: LaneVerificationPolicyReport;
  lanePlanAttempt?: number;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: "Lane Planning Phase",
    jsonOnly: true,
    instructions: [
      "Convert the approved canonical plan into complementary workstream lanes.",
      "Produce only mode: workstream.",
      `Produce exactly ${input.target.effective_lane_count} lane(s). The user requested ${input.target.requested_lane_count}; effective target reason: ${input.target.reason}.`,
      `Never exceed ${input.implementation.max_lane_count} lane(s).`,
      "Use deterministic lane ids: workstream-1, workstream-2, and so on.",
      "Divide implementation areas, not competing candidate implementations.",
      "Do not add verification-only lanes to satisfy a higher requested lane count.",
      "Keep owned_files non-overlapping across lanes.",
      `Use allowed_touch_points sparingly; each lane may list at most ${input.implementation.max_allowed_touch_points_per_lane}.`,
      "Mark every lane with explicit optional.",
      "Include dependencies only when one lane must land before another.",
      "Avoid splitting one tightly coupled edit across lanes.",
      "Automated lane verification must use commands accepted by verifier policy.",
      "Do not use sed, cat, jq, ls, find, git status, or git diff --name-only as pass/fail verifier commands.",
      "Do not use shell substitution, pipelines, redirects, or && in Agent-generated verifier commands.",
      "Use repo-native commands such as pnpm test and pnpm typecheck.",
      'For file content checks, use only verifier-policy-supported fixed-string intent forms such as rg -q --fixed-strings -- "text" path/to/file; the runner will normalize supported forms to Node and must not require rg at execution time.',
      "Pure inspection belongs in lane summary, conflict_risks, or manual review notes, not executable verification_hints, even when the underlying command is commonly installed."
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      { name: "plan.json", value: input.plan },
      { name: "lane-planning-hints.json", value: input.hints },
      { name: "lane-planning-target.json", value: input.target },
      { name: "implementation-config.json", value: input.implementation },
      ...(input.previousLanePlan
        ? [{ name: "previous-lane-plan.json", value: input.previousLanePlan }]
        : []),
      ...(input.laneVerificationPolicy
        ? [{ name: "lane-verification-policy.json", value: input.laneVerificationPolicy }]
        : []),
      ...(input.lanePlanAttempt
        ? [{ name: "lane-plan-attempt.json", value: input.lanePlanAttempt }]
        : [])
    ]
  });
}

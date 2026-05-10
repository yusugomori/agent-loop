import type { RequirementSpec } from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildResearcherPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  previousReason?: string;
  researchSubagentCount: number;
  researchMaxSubagentCount: number;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: "Research Phase",
    jsonOnly: true,
    instructions: [
      "Research the repository context needed to create an implementation plan.",
      "Do not modify files.",
      `The configured researcher subagent budget is ${input.researchSubagentCount}; the v0.4 hard cap is ${input.researchMaxSubagentCount}.`,
      "You may use fewer read-only helpers than the configured budget when the task is small or roles overlap.",
      "Do not exceed the configured researcher subagent budget.",
      "Coordinator-led research roles are: implementation surfaces; tests and verification; patterns and conventions; config, docs, risks, and unknowns.",
      "Return subagent_effective_count and concise subagent_roles coverage metadata.",
      "When the configured researcher subagent budget is 0, return subagent_effective_count: 0 and subagent_roles: [].",
      ...(input.previousReason ? [`This rerun was requested because: ${input.previousReason}`] : [])
    ],
    artifacts: [
      {
        name: "requirements.json",
        value: input.requirements
      }
    ]
  });
}

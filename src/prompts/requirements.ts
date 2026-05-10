import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import type { NormalizedWorkflowInput } from "../workflow/input.js";
import { buildPhasePrompt } from "./common.js";

export function buildRequirementsPrompt(input: {
  skill: ResolvedPhaseSkill;
  normalizedInput: NormalizedWorkflowInput;
  cliTests: string[];
  configTests: string[];
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: "Requirements Phase",
    jsonOnly: true,
    instructions: [
      "Normalize the run input into a small implementation contract.",
      "Use CLI test commands before config default commands when listing obvious test commands."
    ],
    artifacts: [
      {
        name: "input.md",
        value: input.normalizedInput
      },
      {
        name: "test commands",
        value: {
          cli: input.cliTests,
          config: input.configTests
        }
      }
    ]
  });
}

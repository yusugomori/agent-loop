import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";

export type PromptArtifact = {
  name: string;
  value: unknown;
};

export function buildPhasePrompt(options: {
  skill: ResolvedPhaseSkill;
  title: string;
  artifacts: PromptArtifact[];
  instructions?: string[];
  jsonOnly?: boolean;
}): string {
  return [
    options.skill.instructions.trim(),
    "",
    `# ${options.title}`,
    "",
    ...formatInstructions(options.instructions ?? []),
    ...(options.jsonOnly
      ? [
          "Return only JSON matching the attached outputSchema.",
          "Do not include Markdown fences or explanatory prose.",
          "Do not ask the user for input; encode blockers, assumptions, and open questions in the JSON output."
        ]
      : []),
    "",
    ...formatArtifacts(options.artifacts)
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

function formatInstructions(instructions: string[]): string[] {
  if (instructions.length === 0) {
    return [];
  }

  return ["## Orchestrator Instructions", ...instructions.map((item) => `- ${item}`), ""];
}

function formatArtifacts(artifacts: PromptArtifact[]): string[] {
  if (artifacts.length === 0) {
    return [];
  }

  return artifacts.flatMap((artifact) => [
    `## ${artifact.name}`,
    "",
    "```json",
    JSON.stringify(artifact.value, null, 2),
    "```",
    ""
  ]);
}

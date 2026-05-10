import { describe, expect, it } from "vitest";
import {
  DEFAULT_PHASE_SKILLS,
  PhaseSkillRegistry,
  WORKFLOW_PHASES,
  type WorkflowPhase
} from "../src/skills/PhaseSkillRegistry.js";

describe("PhaseSkillRegistry", () => {
  it("loads all built-in skills with metadata", async () => {
    const registry = new PhaseSkillRegistry();
    const skills = await registry.resolveAll();

    expect(Object.keys(skills).sort()).toEqual([...WORKFLOW_PHASES].sort());

    for (const phase of WORKFLOW_PHASES) {
      const skill = skills[phase];
      expect(skill.name).toBe(DEFAULT_PHASE_SKILLS[phase]);
      expect(skill.instructions).toContain(`# Agent Loop`);
      expect(skill.sourcePath).toContain(`src/skills/builtins/${skill.name}/SKILL.md`);
      expect(skill.sourcePath).not.toContain("/.devcontainer/skills/");
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.artifactMode).toMatch(/json|markdown/);
    }

    expect(skills.summarizer.outputSchema).toBeUndefined();
    expect(skills.requirements.outputSchema).toBeDefined();
  });

  it("rejects unknown skill names", async () => {
    const registry = new PhaseSkillRegistry({
      skills: {
        planner: "tmp/old-planner"
      }
    });

    await expect(registry.resolve("planner" as WorkflowPhase)).rejects.toThrow(
      /Unsupported skill for phase planner/
    );
  });
});

import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
  ImplementationPlanSchema,
  ImplementationReportSchema,
  IntegrationReportSchema,
  LanePlanSchema,
  PlanReviewDecisionSchema,
  RequirementSpecSchema,
  ResearchBriefSchema,
  ReviewDecisionSchema,
  VerificationReportSchema
} from "../schemas/index.js";

export const WORKFLOW_PHASES = [
  "requirements",
  "researcher",
  "planner",
  "plan_reviewer",
  "lane_planner",
  "implementer",
  "verifier",
  "integrator",
  "reviewer",
  "summarizer"
] as const;

export type WorkflowPhase = (typeof WORKFLOW_PHASES)[number];

export const BUILTIN_SKILL_NAMES = [
  "agent-loop-requirements",
  "agent-loop-researcher",
  "agent-loop-planner",
  "agent-loop-plan-reviewer",
  "agent-loop-lane-planner",
  "agent-loop-implementer",
  "agent-loop-verifier",
  "agent-loop-integrator",
  "agent-loop-reviewer",
  "agent-loop-summarizer"
] as const;

export type PhaseSkillName = (typeof BUILTIN_SKILL_NAMES)[number];
export type PhaseArtifactMode = "json" | "json_and_markdown" | "markdown";
export type PhaseSandbox = "readOnly" | "workspaceWrite" | "externalSandbox";

export type ResolvedPhaseSkill = {
  phase: WorkflowPhase;
  name: PhaseSkillName;
  description: string;
  instructions: string;
  sourcePath: string;
  sandbox: PhaseSandbox;
  artifactMode: PhaseArtifactMode;
  outputSchema?: object;
};

export type PhaseSkillRegistryOptions = {
  skills?: Partial<Record<WorkflowPhase, string>>;
  sandbox?: Partial<Record<WorkflowPhase, PhaseSandbox>>;
};

export const DEFAULT_PHASE_SKILLS: Record<WorkflowPhase, PhaseSkillName> = {
  requirements: "agent-loop-requirements",
  researcher: "agent-loop-researcher",
  planner: "agent-loop-planner",
  plan_reviewer: "agent-loop-plan-reviewer",
  lane_planner: "agent-loop-lane-planner",
  implementer: "agent-loop-implementer",
  verifier: "agent-loop-verifier",
  integrator: "agent-loop-integrator",
  reviewer: "agent-loop-reviewer",
  summarizer: "agent-loop-summarizer"
};

export const DEFAULT_PHASE_SANDBOX: Record<WorkflowPhase, PhaseSandbox> = {
  requirements: "externalSandbox",
  researcher: "externalSandbox",
  planner: "externalSandbox",
  plan_reviewer: "externalSandbox",
  lane_planner: "externalSandbox",
  implementer: "externalSandbox",
  verifier: "externalSandbox",
  integrator: "externalSandbox",
  reviewer: "externalSandbox",
  summarizer: "externalSandbox"
};

const PHASE_ARTIFACT_MODES: Record<WorkflowPhase, PhaseArtifactMode> = {
  requirements: "json",
  researcher: "json",
  planner: "json_and_markdown",
  plan_reviewer: "json",
  lane_planner: "json",
  implementer: "json",
  verifier: "json",
  integrator: "json",
  reviewer: "json",
  summarizer: "markdown"
};

const PHASE_OUTPUT_SCHEMAS: Partial<Record<WorkflowPhase, object>> = {
  requirements: RequirementSpecSchema,
  researcher: ResearchBriefSchema,
  planner: ImplementationPlanSchema,
  plan_reviewer: PlanReviewDecisionSchema,
  lane_planner: LanePlanSchema,
  implementer: ImplementationReportSchema,
  verifier: VerificationReportSchema,
  integrator: IntegrationReportSchema,
  reviewer: ReviewDecisionSchema
};

export class PhaseSkillRegistry {
  private readonly skills: Record<WorkflowPhase, string>;
  private readonly sandbox: Record<WorkflowPhase, PhaseSandbox>;

  constructor(options: PhaseSkillRegistryOptions = {}) {
    this.skills = {
      ...DEFAULT_PHASE_SKILLS,
      ...options.skills
    };
    this.sandbox = {
      ...DEFAULT_PHASE_SANDBOX,
      ...options.sandbox
    };
  }

  async resolve(phase: WorkflowPhase): Promise<ResolvedPhaseSkill> {
    const name = this.assertBuiltinSkillName(this.skills[phase], phase);
    const sourcePath = await findBuiltInSkillPath(name);
    assertRuntimeSkillPathAllowed(sourcePath);
    const instructions = await readFile(sourcePath, "utf8");
    const metadata = parseSkillFrontmatter(instructions);

    return {
      phase,
      name,
      description: metadata.description,
      instructions,
      sourcePath,
      sandbox: this.sandbox[phase],
      artifactMode: PHASE_ARTIFACT_MODES[phase],
      outputSchema: PHASE_OUTPUT_SCHEMAS[phase]
    };
  }

  async resolveAll(): Promise<Record<WorkflowPhase, ResolvedPhaseSkill>> {
    const entries = await Promise.all(
      WORKFLOW_PHASES.map(async (phase) => [phase, await this.resolve(phase)] as const)
    );
    return Object.fromEntries(entries) as Record<WorkflowPhase, ResolvedPhaseSkill>;
  }

  private assertBuiltinSkillName(value: string, phase: WorkflowPhase): PhaseSkillName {
    if ((BUILTIN_SKILL_NAMES as readonly string[]).includes(value)) {
      return value as PhaseSkillName;
    }

    throw new Error(`Unsupported skill for phase ${phase}: ${value}`);
  }
}

type SkillFrontmatter = {
  description: string;
};

function parseSkillFrontmatter(content: string): SkillFrontmatter {
  if (!content.startsWith("---\n")) {
    return { description: "" };
  }

  const end = content.indexOf("\n---", 4);
  if (end === -1) {
    return { description: "" };
  }

  const parsed = parseYaml(content.slice(4, end)) as unknown;
  if (!isRecord(parsed)) {
    return { description: "" };
  }

  return {
    description: typeof parsed.description === "string" ? parsed.description : ""
  };
}

async function findBuiltInSkillPath(name: PhaseSkillName): Promise<string> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(moduleDir, "builtins", name, "SKILL.md"),
    path.join(moduleDir, "..", "..", "dist", "skills", "builtins", name, "SKILL.md"),
    path.join(process.cwd(), "src", "skills", "builtins", name, "SKILL.md")
  ];

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {}
  }

  throw new Error(`Built-in skill file not found: ${name}`);
}

function assertRuntimeSkillPathAllowed(skillPath: string): void {
  const normalized = path.resolve(skillPath);
  const relativeToCwd = path.relative(process.cwd(), normalized).replace(/\\/g, "/");
  const inRepoTmp = relativeToCwd === "tmp" || relativeToCwd.startsWith("tmp/");
  const inDevcontainerSkills =
    relativeToCwd === ".devcontainer/skills" || relativeToCwd.startsWith(".devcontainer/skills/");

  if (inRepoTmp || inDevcontainerSkills) {
    throw new Error(
      `Runtime skill reads from temporary skill locations are not allowed: ${skillPath}`
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

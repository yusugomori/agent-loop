import type {
  ImplementationPlan,
  LaneEvaluation,
  LanePlan,
  RequirementSpec,
  ResearchBrief
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export type PatchApplicationReport = {
  applied: Array<{
    lane_id: string;
    patch_artifact: string;
  }>;
  conflicts: Array<{
    lane_id: string | null;
    patch_artifact: string | null;
    file: string | null;
    issue: string;
  }>;
};

export function buildIntegratorPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  lanePlan: LanePlan;
  laneEvaluation: LaneEvaluation;
  patchReport: PatchApplicationReport;
  diffSummary: string;
  attempt: number;
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: `Integration Attempt ${input.attempt}`,
    jsonOnly: true,
    instructions: [
      "Reconcile successful workstream lane patches into one final implementation.",
      "Fix integration-scoped issues only: patch conflicts, shared imports/exports, naming/type mismatches, duplicate intermediate code, and lightweight verifier failures caused by integration.",
      "Do not reimplement failed lanes.",
      "Do not change the canonical plan or redesign lane scope.",
      "Do not add dependencies or migrations unless the approved plan already allows them.",
      "Do not bypass deterministic verifier risk gates.",
      "Return only IntegrationReport JSON."
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      { name: "plan.json", value: input.plan },
      { name: "lane-plan.json", value: input.lanePlan },
      { name: "lane-evaluation.json", value: input.laneEvaluation },
      { name: "patch-application-report.json", value: input.patchReport },
      { name: "diff-summary.md", value: input.diffSummary }
    ]
  });
}

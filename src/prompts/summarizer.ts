import type {
  ImplementationPlan,
  RequirementSpec,
  ReviewDecision,
  VerificationReport
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildSummarizerPrompt(input: {
  skill: ResolvedPhaseSkill;
  status: string;
  requirements: RequirementSpec;
  plan: ImplementationPlan;
  verification?: VerificationReport;
  review?: ReviewDecision;
  diffSummary: string;
  commit?: {
    sha: string;
    message: string;
  };
}): string {
  return buildPhasePrompt({
    skill: input.skill,
    title: "Summary Phase",
    instructions: [
      "Write concise Markdown for a human inspecting this run.",
      "Include changed files, verification status, risk flags, review outcome, and the patch location.",
      "For stopped runs, include blocking and nonblocking risk flags when verification.json provides them.",
      "Include manual verification results from verification.manual_verification_results, grouped as substituted, failed substitute, and unresolved; do not invent results."
    ],
    artifacts: [
      { name: "status", value: input.status },
      { name: "requirements.json", value: input.requirements },
      { name: "plan.json", value: input.plan },
      ...(input.verification ? [{ name: "verification.json", value: input.verification }] : []),
      ...(input.review ? [{ name: "review.json", value: input.review }] : []),
      ...(input.commit ? [{ name: "commit.json", value: input.commit }] : []),
      { name: "diff-summary.md", value: input.diffSummary }
    ]
  });
}

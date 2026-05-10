import type {
  ImplementationPlan,
  ImplementationReport,
  IntegrationReport,
  LaneEvaluation,
  LanePlan,
  RequirementSpec,
  ResearchBrief,
  VerificationReport
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";
import { buildPhasePrompt } from "./common.js";

export function buildReviewNormalizerPrompt(input: {
  skill: ResolvedPhaseSkill;
  requirements: RequirementSpec;
  research: ResearchBrief;
  plan: ImplementationPlan;
  implementation?: ImplementationReport;
  verification: VerificationReport;
  rawReview: unknown;
  diffSummary: string;
  attempt: number;
  reviewSubagentCount: number;
  reviewMaxSubagentCount: number;
  lanePlan?: LanePlan;
  lane?: LanePlan["lanes"][number];
  laneScopeFindings?: unknown;
  laneEvaluation?: LaneEvaluation;
  integrationReport?: IntegrationReport;
  context?: "sequential" | "lane" | "final";
}): string {
  const context = input.context ?? "sequential";
  return buildPhasePrompt({
    skill: input.skill,
    title:
      context === "lane"
        ? `Lane Review Normalization ${input.lane?.lane_id ?? ""} Attempt ${input.attempt}`
        : context === "final"
          ? `Final Review Normalization Attempt ${input.attempt}`
          : `Review Normalization Attempt ${input.attempt}`,
    jsonOnly: true,
    instructions: [
      "Convert the raw review and deterministic verifier result into a ReviewDecision artifact.",
      "When verification failed, request changes unless a more specific rerun phase is required.",
      "If verification.blocking_risk_flags is non-empty, return stop and do not override the deterministic verifier gate.",
      `The configured reviewer subreview budget is ${input.reviewSubagentCount}; the v0.4 hard cap is ${input.reviewMaxSubagentCount}.`,
      "You may use fewer read-only subreviews than the configured budget when a smaller review is sufficient.",
      "Do not exceed the configured reviewer subreview budget.",
      "Subreview roles are: correctness and requirements fit; test coverage and verification quality; risk/security-sensitive changes; maintainability and repository convention fit.",
      "Return subreview_effective_count and concise subreviews coverage metadata.",
      "When the configured reviewer subreview budget is 0, return subreview_effective_count: 0 and subreviews: [].",
      "verification.manual_verification_results are supporting evidence for verification quality and acceptance criteria coverage.",
      "Consider unresolved or failed_substitute manual verification results in the main review and in the test coverage / verification quality subreview role when relevant.",
      "Do not return stop solely because manual verification results are unresolved.",
      "If an acceptance criterion has no automated, substituted manual, or diff evidence, changes_requested may be appropriate.",
      ...(context === "lane"
        ? [
            "This is a lane-level review. Evaluate only the lane scope and its allowed touch points.",
            "Treat out-of-scope edits as review concerns and unresolved integration risks unless verifier risk policy already stops the lane."
          ]
        : []),
      ...(context === "final"
        ? [
            "This is the final integration review. Review the canonical plan against the final integration diff and final verification report.",
            "Use lane-evaluation.json only as concise supporting context. Do not require full lane logs."
          ]
        : [])
    ],
    artifacts: [
      { name: "requirements.json", value: input.requirements },
      { name: "research.json", value: input.research },
      { name: "plan.json", value: input.plan },
      ...(input.implementation
        ? [{ name: "implementation.json", value: input.implementation }]
        : []),
      { name: "verification.json", value: input.verification },
      ...(input.lanePlan ? [{ name: "lane-plan.json", value: input.lanePlan }] : []),
      ...(input.lane ? [{ name: "lane.json", value: input.lane }] : []),
      ...(input.laneScopeFindings
        ? [{ name: "lane-scope-findings.json", value: input.laneScopeFindings }]
        : []),
      ...(input.laneEvaluation
        ? [{ name: "lane-evaluation.json", value: input.laneEvaluation }]
        : []),
      ...(input.integrationReport
        ? [{ name: "integration.json", value: input.integrationReport }]
        : []),
      { name: "raw-review.json", value: input.rawReview },
      { name: "diff-summary.md", value: input.diffSummary }
    ]
  });
}

import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { CodexRunner } from "../codex/CodexRunner.js";
import type { ApprovalPolicy, SandboxPolicy } from "../codex/protocol.js";
import { buildSummarizerPrompt } from "../prompts/summarizer.js";
import type {
  ImplementationPlan,
  RequirementSpec,
  ReviewDecision,
  VerificationReport
} from "../schemas/index.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";

export type WriteWorkflowSummaryInput = {
  store: ArtifactStore;
  runner: CodexRunner;
  threadId: string;
  cwd: string;
  sandboxPolicy: SandboxPolicy;
  approvalPolicy?: ApprovalPolicy;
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
};

export async function writeWorkflowSummary(input: WriteWorkflowSummaryInput): Promise<string> {
  try {
    const output = await input.runner.runTurn<unknown>({
      threadId: input.threadId,
      cwd: input.cwd,
      sandboxPolicy: input.sandboxPolicy,
      approvalPolicy: input.approvalPolicy,
      input: buildSummarizerPrompt(input),
      phase: input.skill.phase,
      agent: input.skill.name
    });
    const summary = typeof output === "string" ? output : fallbackSummary(input);
    await input.store.writeSummary(summary.endsWith("\n") ? summary : `${summary}\n`);
    return summary;
  } catch {
    const summary = fallbackSummary(input);
    await input.store.writeSummary(summary);
    return summary;
  }
}

function fallbackSummary(input: WriteWorkflowSummaryInput): string {
  return [
    `# Agent Loop Summary`,
    "",
    `Status: ${input.status}`,
    "",
    `## Task`,
    input.requirements.title,
    "",
    `## Plan`,
    input.plan.title,
    "",
    `## Verification`,
    input.verification ? `ok: ${input.verification.ok}` : "not run",
    "",
    `## Manual Verification`,
    formatManualVerificationSummary(input.verification),
    "",
    `## Risk`,
    input.verification ? riskSummary(input.verification) : "not run",
    "",
    `## Review`,
    input.review ? input.review.summary : "not run",
    "",
    "## Commit",
    input.commit ? `${input.commit.sha} ${input.commit.message}` : "not committed",
    "",
    input.diffSummary,
    ""
  ].join("\n");
}

function formatManualVerificationSummary(verification?: VerificationReport): string {
  const results = verification?.manual_verification_results ?? [];
  if (results.length === 0) {
    return "none";
  }

  const substituted = results.filter((result) => result.status === "substituted");
  const failed = results.filter((result) => result.status === "failed_substitute");
  const unresolved = results.filter((result) => result.status === "unresolved");

  return [
    formatManualVerificationGroup("Substituted", substituted),
    formatManualVerificationGroup("Failed Substitute", failed),
    formatManualVerificationGroup("Unresolved", unresolved)
  ].join("\n\n");
}

function formatManualVerificationGroup(
  title: string,
  results: VerificationReport["manual_verification_results"]
): string {
  if (results.length === 0) {
    return `${title}:\nnone`;
  }

  return [
    `${title}:`,
    ...results.flatMap((result) => [
      `- [${result.phase_id}] ${result.instruction}`,
      ...(result.command ? [`  - command: ${result.command}`] : []),
      ...(result.status === "substituted" ? ["  - result: passed"] : []),
      ...(result.exit_code !== null && result.status === "failed_substitute"
        ? [`  - exit_code: ${result.exit_code}`]
        : []),
      ...(result.evidence ? [`  - evidence: ${result.evidence}`] : []),
      `  - reason: ${result.reason}`
    ])
  ].join("\n");
}

function riskSummary(verification: VerificationReport): string {
  const blocking = verification.blocking_risk_flags ?? [];
  const nonblocking = verification.nonblocking_risk_flags ?? [];
  const detected = verification.risk_flags ?? [];

  return [
    `detected: ${detected.length > 0 ? detected.join(", ") : "none"}`,
    `blocking: ${blocking.length > 0 ? blocking.join(", ") : "none"}`,
    `nonblocking: ${nonblocking.length > 0 ? nonblocking.join(", ") : "none"}`
  ].join("\n");
}

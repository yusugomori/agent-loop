import { describe, expect, it } from "vitest";
import { buildReviewNormalizerPrompt } from "../src/prompts/reviewNormalizer.js";
import { buildSummarizerPrompt } from "../src/prompts/summarizer.js";
import type {
  ImplementationPlan,
  RequirementSpec,
  ResearchBrief,
  VerificationReport
} from "../src/schemas/index.js";
import type { ResolvedPhaseSkill } from "../src/skills/PhaseSkillRegistry.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import { runVerifier } from "../src/verifier/runVerifier.js";
import { writeWorkflowSummary } from "../src/workflow/summary.js";
import { createFixtureGitRepo } from "./helpers/gitRepo.js";

describe("manual verification integration", () => {
  it("runVerifier records manual verification separately without changing automated ok", async () => {
    const repoPath = await createFixtureGitRepo();

    const report = await runVerifier({
      cwd: repoPath,
      cliCommands: ['node -e "process.exit(0)"'],
      plan: plan([
        'Confirm README.md contains "Fixture".',
        'Confirm README.md contains "Missing".',
        "Confirm the UI feels clear on mobile."
      ])
    });

    expect(report.ok).toBe(true);
    expect(report.commands.map((command) => command.command)).toEqual([
      "git diff --check",
      'node -e "process.exit(0)"'
    ]);
    expect(report.command_sources.map(({ command, source }) => ({ command, source }))).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: 'node -e "process.exit(0)"', source: "cli" }
    ]);
    expect(report.failed_commands).toEqual([]);
    expect(report.manual_verification_results.map((result) => result.status)).toEqual([
      "substituted",
      "failed_substitute",
      "unresolved"
    ]);
  });

  it("fallback summary lists manual verification groups", async () => {
    const writes: string[] = [];
    const summary = await writeWorkflowSummary({
      store: {
        writeSummary: async (value: string) => {
          writes.push(value);
        }
      } as never,
      runner: {
        runTurn: async (): Promise<unknown> => {
          throw new Error("summarizer unavailable");
        }
      } as never,
      threadId: "thread-test",
      cwd: process.cwd(),
      sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" } as never,
      skill: skill("summarizer", "agent-loop-summarizer"),
      status: "done",
      requirements: requirements(),
      plan: plan([]),
      verification: verificationReport([
        {
          phase_id: "P1",
          phase_title: "Readme",
          instruction: 'Confirm README.md contains "Fixture".',
          status: "substituted",
          command: fileTextCheckCommand({
            filePath: "README.md",
            text: "Fixture",
            shouldContain: true
          }),
          exit_code: 0,
          evidence: "Matched expected text in README.md.",
          reason: "Manual verification was substituted by a deterministic command."
        },
        {
          phase_id: "P2",
          phase_title: "Visual",
          instruction: "Confirm the UI feels clear on mobile.",
          status: "unresolved",
          command: null,
          exit_code: null,
          evidence: null,
          reason:
            "No deterministic substitute is available for this manual verification instruction."
        }
      ]),
      diffSummary: "README.md"
    });

    expect(writes).toHaveLength(1);
    expect(summary).toContain("## Manual Verification");
    expect(summary).toContain("Substituted:");
    expect(summary).toContain('- [P1] Confirm README.md contains "Fixture".');
    expect(summary).toContain("  - result: passed");
    expect(summary).toContain("Unresolved:");
    expect(summary).toContain("- [P2] Confirm the UI feels clear on mobile.");
  });

  it("adds manual verification guidance to reviewer and summarizer prompts", () => {
    const reviewPrompt = buildReviewNormalizerPrompt({
      skill: skill("reviewer", "agent-loop-reviewer"),
      requirements: requirements(),
      research: research(),
      plan: plan([]),
      verification: verificationReport([]),
      rawReview: { summary: "looks fine" },
      diffSummary: "README.md",
      attempt: 1,
      reviewSubagentCount: 1,
      reviewMaxSubagentCount: 2
    });
    const summaryPrompt = buildSummarizerPrompt({
      skill: skill("summarizer", "agent-loop-summarizer"),
      status: "done",
      requirements: requirements(),
      plan: plan([]),
      verification: verificationReport([]),
      diffSummary: "README.md"
    });

    expect(reviewPrompt).toContain(
      "verification.manual_verification_results are supporting evidence"
    );
    expect(reviewPrompt).toContain(
      "Do not return stop solely because manual verification results are unresolved."
    );
    expect(summaryPrompt).toContain(
      "Include manual verification results from verification.manual_verification_results"
    );
  });
});

function requirements(): RequirementSpec {
  return {
    title: "Update greeting",
    summary: "Update README greeting.",
    goals: ["Update README"],
    non_goals: [],
    acceptance_criteria: [{ id: "AC-1", description: "README contains Fixture" }],
    constraints: [],
    test_commands: [],
    risk: "low",
    open_questions: []
  };
}

function research(): ResearchBrief {
  return {
    subagent_effective_count: 0,
    subagent_roles: [],
    relevant_files: [{ path: "README.md", reason: "Target file" }],
    existing_patterns: [],
    planning_inputs: [],
    test_commands: [],
    risks: [],
    unknowns: []
  };
}

function plan(manualVerification: string[]): ImplementationPlan {
  return {
    title: "Manual verification plan",
    overview: "Check manual verification integration.",
    current_state: [],
    desired_end_state: [],
    out_of_scope: [],
    phases: [
      {
        id: "P1",
        title: "Readme",
        changes_required: [{ file: "README.md", changes: "Update README" }],
        automated_verification: [],
        manual_verification: manualVerification,
        success_criteria: ["README verified"]
      }
    ],
    risks: [],
    open_questions: [],
    markdown: "# Manual verification plan\n"
  };
}

function verificationReport(
  manualVerificationResults: VerificationReport["manual_verification_results"]
): VerificationReport {
  return {
    ok: true,
    commands: [],
    command_sources: [],
    command_policy_results: [],
    failed_commands: [],
    diff_stats: {
      files_changed: 0,
      insertions: 0,
      deletions: 0
    },
    risk_flags: [],
    blocking_risk_flags: [],
    nonblocking_risk_flags: [],
    risk_findings: [],
    manual_verification_results: manualVerificationResults
  };
}

function skill(
  phase: ResolvedPhaseSkill["phase"],
  name: ResolvedPhaseSkill["name"]
): ResolvedPhaseSkill {
  return {
    phase,
    name,
    description: "",
    instructions: "# Test Skill",
    sourcePath: "test",
    sandbox: "externalSandbox",
    artifactMode: "json"
  };
}

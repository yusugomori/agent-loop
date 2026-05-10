import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LanePlan } from "../src/schemas/index.js";
import { evaluateLaneVerificationPolicy } from "../src/verifier/laneVerificationPolicy.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import {
  classifyLaneVerificationHints,
  executableLaneVerificationHints
} from "../src/workflow/laneVerificationHints.js";
import { createFixtureGitRepo } from "./helpers/gitRepo.js";

describe("lane verification hints", () => {
  it("classifies executable, prose, empty, and mixed hints", () => {
    const selections = classifyLaneVerificationHints([
      " Verify README manually.",
      "pnpm test",
      "",
      "git diff --name-only"
    ]);

    expect(selections).toEqual([
      {
        hint: "Verify README manually.",
        executable: false,
        reason: "prose lane verification hint ignored"
      },
      {
        hint: "pnpm test",
        executable: true,
        reason: "lane verification hint treated as executable command"
      },
      {
        hint: "",
        executable: false,
        reason: "empty lane verification hint ignored"
      },
      {
        hint: "git diff --name-only",
        executable: true,
        reason: "lane verification hint treated as executable command"
      }
    ]);
    expect(executableLaneVerificationHints(selections.map((selection) => selection.hint))).toEqual([
      "pnpm test",
      "git diff --name-only"
    ]);
  });
});

describe("evaluateLaneVerificationPolicy", () => {
  it("accepts package scripts, normalizes fixed-string checks, ignores prose, and rejects inspection-only commands", async () => {
    const repoPath = await createFixtureGitRepo("agent-loop-lane-policy-");
    await writeFile(
      path.join(repoPath, "package.json"),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
      "utf8"
    );
    const report = await evaluateLaneVerificationPolicy({
      cwd: repoPath,
      lanePlan: lanePlan([
        "Verify README manually.",
        "pnpm test",
        'rg -q --fixed-strings -- "Fixture" README.md',
        "git diff --name-only"
      ])
    });

    expect(report.ok).toBe(false);
    expect(report.rejected_count).toBe(1);
    expect(report.results.map((result) => result.action)).toEqual([
      "ignored",
      "accepted",
      "normalized",
      "rejected"
    ]);
    expect(report.results[2]).toMatchObject({
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Fixture",
        shouldContain: true
      })
    });
    expect(report.results[3]).toMatchObject({
      original_command: "git diff --name-only",
      blocking: true,
      reason:
        "Inspection-only commands belong in research/implementation logs or manual verification evidence, not automated pass/fail verification."
    });
  });

  it("rejects unsupported shell syntax and sed-based checks", async () => {
    const repoPath = await createFixtureGitRepo("agent-loop-lane-policy-shell-");
    const report = await evaluateLaneVerificationPolicy({
      cwd: repoPath,
      lanePlan: lanePlan(["echo $(pwd)", 'test "$(sed -n \'1p\' README.md)" = "Fixture"'])
    });

    expect(report.ok).toBe(false);
    expect(report.rejected_count).toBe(2);
    expect(report.results[0]).toMatchObject({
      action: "rejected",
      reason: "Unsupported shell syntax in Agent-generated verifier command."
    });
    expect(report.results[1]).toMatchObject({
      action: "rejected",
      reason:
        "Unsupported Agent-generated verifier command. Use repo-native test/typecheck/lint commands or a supported fixed-string file check."
    });
  });
});

function lanePlan(verificationHints: string[]): LanePlan {
  return {
    mode: "workstream",
    lane_count: 1,
    lanes: [
      {
        lane_id: "workstream-1",
        title: "README",
        summary: "Update README.",
        owned_files: ["README.md"],
        allowed_touch_points: [],
        dependencies: [],
        optional: false,
        acceptance_criteria_slice: ["AC-1"],
        verification_hints: verificationHints,
        conflict_risks: []
      }
    ]
  };
}

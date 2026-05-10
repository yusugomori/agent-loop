import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ImplementationPlan } from "../src/schemas/index.js";
import { evaluateManualVerification } from "../src/verifier/manualVerification.js";
import {
  agentLoopHelpTextCheckCommand,
  diffNameOnlyCommand,
  fileTextCheckCommand
} from "../src/verifier/portableCommands.js";
import { createFixtureGitRepo, trackFixtureRepo } from "./helpers/gitRepo.js";

describe("evaluateManualVerification", () => {
  it("returns an empty result when the plan has no manual verification", async () => {
    const repoPath = await createRepo();

    await expect(
      evaluateManualVerification({
        cwd: repoPath,
        plan: plan([])
      })
    ).resolves.toEqual([]);
  });

  it("substitutes a contains-text check with fixed-string rg and passes when text exists", async () => {
    const repoPath = await createRepo();
    await writeFile(path.join(repoPath, "README.md"), "# Fixture\n\nHello\n", "utf8");

    const [result] = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan(['Confirm README.md contains "Hello".'])
    });

    expect(result).toMatchObject({
      phase_id: "P1",
      phase_title: "Manual checks",
      instruction: 'Confirm README.md contains "Hello".',
      status: "substituted",
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Hello",
        shouldContain: true
      }),
      exit_code: 0,
      evidence: "Matched expected text in README.md."
    });
  });

  it("returns failed_substitute when a contains-text check does not match", async () => {
    const repoPath = await createRepo();
    await writeFile(path.join(repoPath, "README.md"), "# Fixture\n\nGoodbye\n", "utf8");

    const [result] = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan(['Confirm README.md contains "Hello".'])
    });

    expect(result).toMatchObject({
      status: "failed_substitute",
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Hello",
        shouldContain: true
      }),
      exit_code: 1,
      evidence: "Substitute command exited with code 1."
    });
  });

  it("supports does-not-contain substitutions as pass and fail outcomes", async () => {
    const repoPath = await createRepo();
    await writeFile(path.join(repoPath, "README.md"), "# Fixture\n\nHello\n", "utf8");

    const results = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan([
        'Confirm README.md does not contain "Secret".',
        'Verify README.md excludes "Hello".'
      ])
    });

    expect(results[0]).toMatchObject({
      status: "substituted",
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Secret",
        shouldContain: false
      }),
      exit_code: 0,
      evidence: "Confirmed expected text is absent from README.md."
    });
    expect(results[1]).toMatchObject({
      status: "failed_substitute",
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Hello",
        shouldContain: false
      }),
      exit_code: 1
    });
  });

  it("substitutes exact line and single-file diff checks", async () => {
    const repoPath = await createFixtureGitRepo();
    await writeFile(
      path.join(repoPath, "README.md"),
      "# Fixture\n\nHello from agent-loop.\n",
      "utf8"
    );

    const results = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan([
        "Open README.md and confirm the greeting line reads exactly `Hello from agent-loop.` including capitalization and trailing period.",
        "Confirm the diff shows only README.md changed, with no edits to adjacent files."
      ])
    });

    expect(results[0]).toMatchObject({
      status: "substituted",
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Hello from agent-loop.",
        shouldContain: true,
        match: "line"
      }),
      exit_code: 0,
      evidence: "Matched expected text in README.md."
    });
    expect(results[1]).toMatchObject({
      status: "substituted",
      command: diffNameOnlyCommand(["README.md"]),
      exit_code: 0,
      evidence: "Confirmed git diff --name-only contains only README.md."
    });
  });

  it("leaves unrecognized UI or visual checks unresolved with no command", async () => {
    const repoPath = await createRepo();

    const [result] = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan(["Confirm the UI feels clear on mobile."])
    });

    expect(result).toMatchObject({
      status: "unresolved",
      command: null,
      exit_code: null,
      evidence: null,
      reason: "No deterministic substitute is available for this manual verification instruction."
    });
  });

  it("leaves unsafe paths unresolved without executing commands", async () => {
    const repoPath = await createRepo();

    const results = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan([
        `Confirm ${path.join(repoPath, "README.md")} contains "Hello".`,
        'Confirm ../README.md contains "Hello".',
        'Confirm .agent-loop/config.yml contains "Hello".'
      ])
    });

    expect(results.map((result) => result.status)).toEqual([
      "unresolved",
      "unresolved",
      "unresolved"
    ]);
    expect(results.map((result) => result.command)).toEqual([null, null, null]);
    expect(results[0].reason).toContain("Absolute paths");
    expect(results[1].reason).toContain("..");
    expect(results[2].reason).toContain(".agent-loop");
  });

  it("substitutes only whitelisted agent-loop help subcommands", async () => {
    const repoPath = await createRepo();
    await mkdir(path.join(repoPath, "dist"), { recursive: true });
    await writeFile(
      path.join(repoPath, "dist", "cli.js"),
      [
        "const subcommand = process.argv[2];",
        `const longOutput = \`WHOLE_HELP_OUTPUT \${"x".repeat(2000)} --otel-console --json for \${subcommand}\`;`,
        "console.log(longOutput);",
        ""
      ].join("\n"),
      "utf8"
    );

    const results = await evaluateManualVerification({
      cwd: repoPath,
      plan: plan([
        'Confirm agent-loop run --help includes "--otel-console".',
        'Confirm agent-loop doctor --help includes "--json".'
      ])
    });

    expect(results[0]).toMatchObject({
      status: "substituted",
      command: agentLoopHelpTextCheckCommand("run", "--otel-console"),
      exit_code: 0
    });
    expect(results[0].evidence).toContain("--otel-console");
    expect(results[0].evidence).not.toContain("WHOLE_HELP_OUTPUT");
    expect(results[1]).toMatchObject({
      status: "unresolved",
      command: null,
      exit_code: null
    });
    expect(results[1].reason).toContain(
      "only supports run, status, diff, commit, clean, and resume"
    );
  });
});

async function createRepo(): Promise<string> {
  return trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-manual-")));
}

function plan(manualVerification: string[]): ImplementationPlan {
  return {
    title: "Manual verification plan",
    overview: "Check manual verification substitutions.",
    current_state: [],
    desired_end_state: [],
    out_of_scope: [],
    phases: [
      {
        id: "P1",
        title: "Manual checks",
        changes_required: [{ file: "README.md", changes: "Update README" }],
        automated_verification: [],
        manual_verification: manualVerification,
        success_criteria: []
      }
    ],
    risks: [],
    open_questions: [],
    markdown: "# Manual verification plan\n"
  };
}

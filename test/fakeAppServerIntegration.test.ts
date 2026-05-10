import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCommand, shellQuote } from "../src/utils/exec.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import { runAgentLoop } from "../src/workflow/runWorkflow.js";
import { createMinimalFixtureGitRepo } from "./helpers/gitRepo.js";

const repoRoot = process.cwd();

describe("fake app-server integration fixtures", () => {
  it("runs the happy path through the CLI", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "happy-path.json")
    });

    const result = await runCommand({
      command: `pnpm --silent agent-loop run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --no-worktree --quiet`,
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Status: done");
    const runDir = extractRunDir(result.stdout);
    expect(await readFile(path.join(runDir, "summary.md"), "utf8")).toContain(
      "fake app-server happy path completed"
    );
  });

  it("completes the happy path and writes summary.md", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "happy-path.json")
    });

    const result = await runAgentLoop({
      repo: fixtureRepo,
      task: "Update greeting",
      maxIterations: 3,
      maxPlanRevisions: 3,
      tests: [],
      useWorktree: false,
      network: false,
      autoCommit: false,
      dryRun: false,
      logLevel: "silent"
    });

    expect(result.status).toBe("done");
    expect(await readFile(path.join(result.runDir, "summary.md"), "utf8")).toContain(
      "fake app-server happy path completed"
    );
    expect(await readdir(path.join(result.runDir, "artifacts"))).toEqual(
      expect.arrayContaining([
        "requirements.json",
        "research.json",
        "plan.json",
        "plan.md",
        "plan-review-initial.json",
        "execution-policy-initial.json",
        "implementation-1.json",
        "verification-1.json",
        "review-1.json"
      ])
    );
  });

  it("lists manual verification evidence in fallback summary.md", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(
        repoRoot,
        "test",
        "fixtures",
        "fake-app-server",
        "manual-verification.json"
      )
    });

    const result = await runAgentLoop({
      repo: fixtureRepo,
      task: "Update greeting",
      maxIterations: 3,
      maxPlanRevisions: 3,
      tests: [],
      useWorktree: false,
      network: false,
      autoCommit: false,
      dryRun: false,
      logLevel: "silent"
    });

    expect(result.status).toBe("done");
    const verification = JSON.parse(
      await readFile(path.join(result.runDir, "artifacts", "verification-1.json"), "utf8")
    ) as { manual_verification_results: Array<{ status: string }> };
    expect(verification.manual_verification_results.map((manual) => manual.status)).toEqual([
      "substituted",
      "unresolved"
    ]);
    const summary = await readFile(path.join(result.runDir, "summary.md"), "utf8");
    expect(summary).toContain("## Manual Verification");
    expect(summary).toContain("Substituted:");
    expect(summary).toContain('Confirm README.md contains "Hello".');
    expect(summary).toContain(
      fileTextCheckCommand({
        filePath: "README.md",
        text: "Hello",
        shouldContain: true
      })
    );
    expect(summary).toContain("Unresolved:");
    expect(summary).toContain("Confirm the UI feels clear on mobile.");
  });

  it("completes the review-loop fake script", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "review-loop.json")
    });

    const result = await runAgentLoop({
      repo: fixtureRepo,
      task: "Update greeting",
      maxIterations: 3,
      maxPlanRevisions: 3,
      tests: [],
      useWorktree: false,
      network: false,
      autoCommit: false,
      dryRun: false,
      logLevel: "silent"
    });

    expect(result.status).toBe("done");
    expect(await readdir(path.join(result.runDir, "artifacts"))).toEqual(
      expect.arrayContaining(["implementation-1.json", "implementation-2.json", "review-2.json"])
    );
    expect(await readFile(path.join(result.runDir, "summary.md"), "utf8")).toContain(
      "fake app-server review loop completed"
    );
  });
});

function extractRunDir(output: string): string {
  const match = /^Run directory: (.+)$/m.exec(output);
  if (!match) {
    throw new Error(`Run directory not found in output:\n${output}`);
  }
  return match[1];
}

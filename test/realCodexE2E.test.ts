import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCommand, shellQuote } from "../src/utils/exec.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import { createFixtureGitRepo, runRequired } from "./helpers/gitRepo.js";

const repoRoot = process.cwd();
const LIVE_E2E_TIMEOUT_MS = Number(process.env.AGENT_LOOP_REAL_CODEX_E2E_TIMEOUT_MS ?? "1800000");
const describeLiveCodex = process.env.AGENT_LOOP_REAL_CODEX_E2E === "1" ? describe : describe.skip;

type WorkflowState = {
  status?: string;
};

describeLiveCodex("real Codex CLI e2e", () => {
  it(
    "runs agent-loop through codex app-server to done",
    async () => {
      const codexVersion = await runCommand({
        command: "codex --version",
        cwd: repoRoot,
        timeoutMs: 30_000
      });
      if (codexVersion.exitCode !== 0) {
        throw new Error(
          [
            "codex CLI is required for the live e2e test.",
            `stdout:\n${codexVersion.stdout}`,
            `stderr:\n${codexVersion.stderr}`
          ].join("\n")
        );
      }

      const fixtureRepo = await createFixtureGitRepo("agent-loop-real-codex-");
      await writeFile(
        path.join(fixtureRepo, ".gitignore"),
        ".agent-loop/runs/\n.agent-loop/worktrees/\n",
        "utf8"
      );
      await runRequired("git add .gitignore", fixtureRepo);
      await runRequired("git commit -m ignore-agent-loop-artifacts", fixtureRepo);

      const expectedLine = "Real Codex e2e passed.";
      const assertionCommand = fileTextCheckCommand({
        filePath: "README.md",
        text: expectedLine,
        shouldContain: true
      });
      const task = [
        `Modify README.md only: keep the existing heading and add a new line exactly "${expectedLine}".`,
        "The operator-provided verification command will check this text.",
        "Do not change any other tracked file."
      ].join(" ");
      const command = [
        "pnpm --silent agent-loop run",
        `--repo ${shellQuote(fixtureRepo)}`,
        `--task ${shellQuote(task)}`,
        "--no-worktree",
        "--quiet",
        `--test ${shellQuote(assertionCommand)}`
      ].join(" ");

      const result = await runCommand({
        command,
        cwd: repoRoot,
        timeoutMs: LIVE_E2E_TIMEOUT_MS,
        maxOutputBytes: 2_000_000
      });

      if (result.exitCode !== 0) {
        process.env.AGENT_LOOP_KEEP_TMP = "1";
        throw new Error(
          [
            `live Codex e2e failed with exit code ${result.exitCode}`,
            `fixture repo left at: ${fixtureRepo}`,
            `command: ${result.command}`,
            `stdout:\n${result.stdout}`,
            `stderr:\n${result.stderr}`
          ].join("\n")
        );
      }

      try {
        expect(result.stdout).toMatch(/^Status: done$/m);
        const runDir = extractRunDir(result.stdout);
        const state = JSON.parse(
          await readFile(path.join(runDir, "state.json"), "utf8")
        ) as WorkflowState;
        expect(state.status).toBe("done");
        expect(await readFile(path.join(fixtureRepo, "README.md"), "utf8")).toContain(expectedLine);
        const summary = await readFile(path.join(runDir, "summary.md"), "utf8");
        expect(summary.trim().length).toBeGreaterThan(0);
      } catch (error) {
        process.env.AGENT_LOOP_KEEP_TMP = "1";
        throw error;
      }
    },
    LIVE_E2E_TIMEOUT_MS + 30_000
  );
});

function extractRunDir(output: string): string {
  const match = /^Run directory: (.+)$/m.exec(output);
  if (!match) {
    throw new Error(`Run directory not found in output:\n${output}`);
  }
  return match[1];
}

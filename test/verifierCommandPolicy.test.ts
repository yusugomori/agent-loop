import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateVerifierCommandPolicy } from "../src/verifier/commandPolicy.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import type { VerifierCommandSource } from "../src/verifier/testCommands.js";
import { createFixtureGitRepo } from "./helpers/gitRepo.js";

describe("evaluateVerifierCommandPolicy", () => {
  it("accepts trusted verifier command sources as written", async () => {
    const repoPath = await createFixtureGitRepo();
    const command = "jq . package.json && echo ok";
    const sources: VerifierCommandSource[] = ["builtin", "cli", "config", "inferred"];

    for (const source of sources) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source,
          command
        })
      ).resolves.toMatchObject({
        action: "accepted",
        command,
        blocking: false
      });
    }
  });

  it("does not rewrite trusted rg fixed-string commands", async () => {
    const repoPath = await createFixtureGitRepo();
    const command = 'rg -q --fixed-strings -- "Fixture" README.md';

    for (const source of ["cli", "config"] as const) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source,
          command
        })
      ).resolves.toEqual({
        action: "accepted",
        command,
        reason: `${source} verifier command accepted as written`,
        blocking: false
      });
    }
  });

  it("policy-checks Agent-generated command sources", async () => {
    const repoPath = await createFixtureGitRepo();
    const sources: VerifierCommandSource[] = ["lane", "plan", "requirements", "research"];

    for (const source of sources) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source,
          command: "jq . package.json"
        })
      ).resolves.toMatchObject({
        action: "rejected",
        command: null,
        blocking: true
      });
    }
  });

  it("normalizes supported fixed-string file checks to portable Node commands", async () => {
    const repoPath = await createFixtureGitRepo();
    const expected = fileTextCheckCommand({
      filePath: "README.md",
      text: "Fixture",
      shouldContain: true
    });
    const commands = [
      'rg -q --fixed-strings -- "Fixture" README.md',
      'grep -qF -- "Fixture" README.md',
      'grep -Fq -- "Fixture" README.md',
      'git grep -q --fixed-strings -- "Fixture" -- README.md'
    ];

    for (const command of commands) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source: "plan",
          command
        })
      ).resolves.toMatchObject({
        action: "normalized",
        command: expected,
        blocking: false
      });
    }
  });

  it("normalizes negated fixed-string file checks", async () => {
    const repoPath = await createFixtureGitRepo();

    await expect(
      evaluateVerifierCommandPolicy({
        cwd: repoPath,
        source: "plan",
        command: '! grep -qF -- "Secret" README.md'
      })
    ).resolves.toMatchObject({
      action: "normalized",
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Secret",
        shouldContain: false
      }),
      blocking: false
    });
  });

  it("rejects inspection-only Agent-generated commands", async () => {
    const repoPath = await createFixtureGitRepo();
    const commands = [
      "git diff --name-only",
      "git status",
      "cat README.md",
      "sed -n '1,20p' README.md",
      "ls README.md",
      "find . -type f",
      "jq . package.json"
    ];

    for (const command of commands) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source: "plan",
          command
        })
      ).resolves.toMatchObject({
        action: "rejected",
        command: null,
        reason:
          "Inspection-only commands belong in research/implementation logs or manual verification evidence, not automated pass/fail verification.",
        blocking: true
      });
    }
  });

  it("rejects unsupported shell syntax from Agent-generated commands", async () => {
    const repoPath = await createFixtureGitRepo();
    const commands = [
      "npm test && npm run typecheck",
      'node -e "process.exit(0)" | jq .',
      "echo $(pwd)",
      "echo `pwd`"
    ];

    for (const command of commands) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source: "plan",
          command
        })
      ).resolves.toEqual({
        action: "rejected",
        command: null,
        reason: "Unsupported shell syntax in Agent-generated verifier command.",
        blocking: true
      });
    }
  });

  it("allows only repo-local package verification scripts", async () => {
    const repoPath = await createFixtureGitRepo();
    await writePackageJson(repoPath, {
      scripts: {
        test: "vitest run",
        typecheck: "tsc -p tsconfig.json --noEmit",
        lint: "eslint .",
        build: "tsc -p tsconfig.json"
      }
    });

    for (const command of [
      "npm test",
      "pnpm test -- test/foo.test.ts",
      "pnpm test test/foo.test.ts",
      "npm run typecheck",
      "pnpm run typecheck",
      "pnpm typecheck",
      "yarn lint"
    ]) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source: "plan",
          command
        })
      ).resolves.toMatchObject({
        action: "accepted",
        command,
        blocking: false
      });
    }

    for (const command of [
      "pnpm install",
      "npm publish",
      "pnpm deploy",
      "npm run build",
      "pnpm typecheck --watch",
      "pnpm test -- --runInBand"
    ]) {
      await expect(
        evaluateVerifierCommandPolicy({
          cwd: repoPath,
          source: "plan",
          command
        })
      ).resolves.toMatchObject({
        action: "rejected",
        command: null,
        blocking: true
      });
    }
  });

  it("requires package scripts and language manifests before accepting repo-native commands", async () => {
    const repoPath = await createFixtureGitRepo();

    await expect(
      evaluateVerifierCommandPolicy({
        cwd: repoPath,
        source: "plan",
        command: "npm test"
      })
    ).resolves.toMatchObject({
      action: "rejected",
      reason: "package.json does not define a test script."
    });

    await writePackageJson(repoPath, {
      scripts: {
        test: "vitest run"
      }
    });
    await writeFile(path.join(repoPath, "Cargo.toml"), '[package]\nname = "fixture"\n', "utf8");
    await writeFile(
      path.join(repoPath, "go.mod"),
      "module example.com/fixture\n\ngo 1.22\n",
      "utf8"
    );

    await expect(
      evaluateVerifierCommandPolicy({
        cwd: repoPath,
        source: "plan",
        command: "npm test"
      })
    ).resolves.toMatchObject({ action: "accepted", command: "npm test" });
    await expect(
      evaluateVerifierCommandPolicy({
        cwd: repoPath,
        source: "plan",
        command: "cargo test"
      })
    ).resolves.toMatchObject({ action: "accepted", command: "cargo test" });
    await expect(
      evaluateVerifierCommandPolicy({
        cwd: repoPath,
        source: "plan",
        command: "go test ./..."
      })
    ).resolves.toMatchObject({ action: "accepted", command: "go test ./..." });
  });
});

async function writePackageJson(repoPath: string, packageJson: unknown): Promise<void> {
  await writeFile(
    path.join(repoPath, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
    "utf8"
  );
}

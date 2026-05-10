import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentLoopConfig } from "../src/config.js";
import type { RunTelemetry } from "../src/observability/runtime.js";
import type { ImplementationPlan, RequirementSpec, ResearchBrief } from "../src/schemas/index.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import { chooseVerifierCommands, runVerifier } from "../src/verifier/runVerifier.js";
import { chooseVerifierCommandPlan } from "../src/verifier/testCommands.js";
import { createFixtureGitRepo, runRequired } from "./helpers/gitRepo.js";

const plan: ImplementationPlan = {
  title: "Plan",
  overview: "Overview",
  current_state: [],
  desired_end_state: [],
  out_of_scope: [],
  phases: [
    {
      id: "P1",
      title: "One",
      changes_required: [{ file: "a.ts", changes: "change it" }],
      automated_verification: ["npm test", "npm test"],
      manual_verification: [],
      success_criteria: []
    },
    {
      id: "P2",
      title: "Two",
      changes_required: [{ file: "b.ts", changes: "change it" }],
      automated_verification: ["npm run typecheck"],
      manual_verification: [],
      success_criteria: []
    }
  ],
  risks: [],
  open_questions: [],
  markdown: "# Plan\n"
};

const requirements: RequirementSpec = {
  title: "Requirement",
  summary: "Summary",
  goals: [],
  non_goals: [],
  acceptance_criteria: [],
  constraints: [],
  test_commands: ["npm run req"],
  risk: "low",
  open_questions: []
};

const research: ResearchBrief = {
  subagent_effective_count: 0,
  subagent_roles: [],
  relevant_files: [],
  existing_patterns: [],
  planning_inputs: [],
  test_commands: ["npm run research"],
  risks: [],
  unknowns: []
};

const config: Pick<AgentLoopConfig, "tests" | "limits"> = {
  tests: {
    default_commands: ["npm run config"]
  },
  limits: {
    max_diff_lines: 800,
    stop_on_new_dependency: true,
    stop_on_lockfile_change: true,
    stop_on_migration: true,
    stop_on_auth_or_payment_change: true,
    stop_on_large_diff: true,
    stop_on_forbidden_path: true,
    forbidden_paths: [".env", ".env.", ".npmrc", ".pypirc", ".agent-loop/", ".ssh/"]
  }
};

describe("runVerifier", () => {
  it("always prepends git diff --check", async () => {
    const repoPath = await createFixtureGitRepo();

    const report = await runVerifier({
      cwd: repoPath,
      cliCommands: ['node -e "process.exit(0)"'],
      config
    });

    expect(report.commands.map((command) => command.command)).toEqual([
      "git diff --check",
      'node -e "process.exit(0)"'
    ]);
    expect(report.command_sources).toEqual([
      {
        command: "git diff --check",
        source: "builtin",
        reason: "always run git diff --check; builtin verifier command accepted as written"
      },
      {
        command: 'node -e "process.exit(0)"',
        source: "cli",
        reason: "CLI --test command; cli verifier command accepted as written"
      }
    ]);
    expect(report.command_policy_results).toEqual([
      {
        source: "builtin",
        original_command: "git diff --check",
        command: "git diff --check",
        action: "accepted",
        reason: "builtin verifier command accepted as written",
        blocking: false
      },
      {
        source: "cli",
        original_command: 'node -e "process.exit(0)"',
        command: 'node -e "process.exit(0)"',
        action: "accepted",
        reason: "cli verifier command accepted as written",
        blocking: false
      }
    ]);
    expect(report.failed_commands).toEqual([]);
    expect(report.manual_verification_results).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("records manual verification without changing automated command semantics", async () => {
    const repoPath = await createFixtureGitRepo();

    const report = await runVerifier({
      cwd: repoPath,
      cliCommands: ['node -e "process.exit(0)"'],
      plan: planWithManualVerification([
        'Confirm README.md contains "Fixture".',
        'Confirm README.md contains "Missing".',
        "Confirm the UI feels clear on mobile."
      ]),
      config
    });

    expect(report.ok).toBe(true);
    expect(report.commands.map((command) => command.command)).toEqual([
      "git diff --check",
      'node -e "process.exit(0)"'
    ]);
    expect(report.command_sources.map(commandSourcePair)).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: 'node -e "process.exit(0)"', source: "cli" }
    ]);
    expect(report.failed_commands).toEqual([]);
    expect(report.manual_verification_results.map((result) => result.status)).toEqual([
      "substituted",
      "failed_substitute",
      "unresolved"
    ]);
    expect(report.manual_verification_results[1]).toMatchObject({
      instruction: 'Confirm README.md contains "Missing".',
      command: fileTextCheckCommand({
        filePath: "README.md",
        text: "Missing",
        shouldContain: true
      }),
      exit_code: 1
    });
    expect(report.manual_verification_results[2]).toMatchObject({
      instruction: "Confirm the UI feels clear on mobile.",
      command: null,
      exit_code: null
    });
  });

  it("emits command start and completion telemetry without stdout or stderr bodies", async () => {
    const repoPath = await createFixtureGitRepo();
    const telemetryEvents: unknown[] = [];
    const telemetry = {
      verifierCommandStarted: async (input: unknown) => {
        telemetryEvents.push({ type: "started", input });
      },
      verifierCommandCompleted: async (input: unknown) => {
        telemetryEvents.push({ type: "completed", input });
      }
    } as unknown as RunTelemetry;

    const report = await runVerifier({
      cwd: repoPath,
      cliCommands: ["node -e \"console.log('verification output')\""],
      config,
      telemetry,
      attempt: 2
    });

    expect(report.ok).toBe(true);
    expect(telemetryEvents).toEqual([
      {
        type: "started",
        input: {
          command: "git diff --check",
          attempt: 2
        }
      },
      expect.objectContaining({
        type: "completed",
        input: expect.objectContaining({
          command: "git diff --check",
          attempt: 2,
          exitCode: 0,
          timedOut: false,
          stdoutBytes: 0,
          stderrBytes: 0
        })
      }),
      {
        type: "started",
        input: {
          command: "node -e \"console.log('verification output')\"",
          attempt: 2
        }
      },
      expect.objectContaining({
        type: "completed",
        input: expect.objectContaining({
          command: "node -e \"console.log('verification output')\"",
          attempt: 2,
          exitCode: 0,
          timedOut: false,
          stdoutBytes: expect.any(Number),
          stderrBytes: 0
        })
      })
    ]);
    expect(JSON.stringify(telemetryEvents)).not.toContain("verification output\\n");
  });

  it("chooses commands by documented priority and de-duplicates", () => {
    expect(
      chooseVerifierCommands({
        cliCommands: ["npm run cli", "npm run cli", "git diff --check"],
        plan,
        requirements,
        research,
        config
      })
    ).toEqual(["git diff --check", "npm run cli"]);

    expect(
      chooseVerifierCommands({
        plan,
        requirements,
        research,
        config
      })
    ).toEqual(["git diff --check", "npm test", "npm run typecheck"]);

    expect(
      chooseVerifierCommands({
        requirements,
        research,
        config
      })
    ).toEqual(["git diff --check", "npm run req"]);

    expect(
      chooseVerifierCommands({
        research,
        config
      })
    ).toEqual(["git diff --check", "npm run research"]);

    expect(
      chooseVerifierCommands({
        config
      })
    ).toEqual(["git diff --check", "npm run config"]);

    expect(chooseVerifierCommands({})).toEqual(["git diff --check"]);
  });

  it("records command source metadata by documented priority", async () => {
    const repoPath = await createFixtureGitRepo();

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          cliCommands: ["npm run cli", "npm run cli", "git diff --check"],
          laneCommands: ["pnpm test -- test/lane.test.ts"],
          plan,
          requirements,
          research,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm run cli", source: "cli" }
    ]);

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          laneCommands: ["pnpm test -- test/lane.test.ts"],
          plan,
          requirements,
          research,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "pnpm test -- test/lane.test.ts", source: "lane" }
    ]);

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          plan,
          requirements,
          research,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm test", source: "plan" },
      { command: "npm run typecheck", source: "plan" }
    ]);

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          requirements,
          research,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm run req", source: "requirements" }
    ]);

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          research,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm run research", source: "research" }
    ]);

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm run config", source: "config" }
    ]);
  });

  it("keeps trusted rg fixed-string checks unchanged during command selection", async () => {
    const repoPath = await createFixtureGitRepo();
    const command = 'rg -q --fixed-strings -- "Fixture" README.md';

    expect(
      await chooseVerifierCommandPlan({
        cwd: repoPath,
        cliCommands: [command]
      })
    ).toMatchObject([
      {
        command: "git diff --check",
        source: "builtin",
        original_command: "git diff --check",
        policy_action: "accepted"
      },
      {
        command,
        source: "cli",
        original_command: command,
        policy_action: "accepted"
      }
    ]);

    expect(
      await chooseVerifierCommandPlan({
        cwd: repoPath,
        config: {
          ...config,
          tests: {
            default_commands: [command]
          }
        }
      })
    ).toMatchObject([
      {
        command: "git diff --check",
        source: "builtin",
        original_command: "git diff --check",
        policy_action: "accepted"
      },
      {
        command,
        source: "config",
        original_command: command,
        policy_action: "accepted"
      }
    ]);
  });

  it("records normalized Agent-generated commands as executed commands and policy results", async () => {
    const repoPath = await createFixtureGitRepo();
    const originalCommand = 'rg -q --fixed-strings -- "Fixture" README.md';
    const normalizedCommand = fileTextCheckCommand({
      filePath: "README.md",
      text: "Fixture",
      shouldContain: true
    });

    const report = await runVerifier({
      cwd: repoPath,
      plan: planWithAutomatedVerification([originalCommand]),
      config
    });

    expect(report.ok).toBe(true);
    expect(report.commands.map(({ command, exit_code }) => ({ command, exit_code }))).toEqual([
      { command: "git diff --check", exit_code: 0 },
      { command: normalizedCommand, exit_code: 0 }
    ]);
    expect(report.command_sources.map(commandSourcePair)).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: normalizedCommand, source: "plan" }
    ]);
    expect(report.command_policy_results).toEqual([
      {
        source: "builtin",
        original_command: "git diff --check",
        command: "git diff --check",
        action: "accepted",
        reason: "builtin verifier command accepted as written",
        blocking: false
      },
      {
        source: "plan",
        original_command: originalCommand,
        command: normalizedCommand,
        action: "normalized",
        reason: "portable fixed-string file check substituted for rg",
        blocking: false
      }
    ]);
    expect(report.failed_commands).toEqual([]);
  });

  it("records rejected Agent-generated commands as synthetic verifier failures", async () => {
    const repoPath = await createFixtureGitRepo();
    const rejectedCommand = "jq . package.json";
    const telemetryEvents: unknown[] = [];
    const telemetry = {
      verifierCommandStarted: async (input: unknown) => {
        telemetryEvents.push({ type: "started", input });
      },
      verifierCommandCompleted: async (input: unknown) => {
        telemetryEvents.push({ type: "completed", input });
      }
    } as unknown as RunTelemetry;

    const report = await runVerifier({
      cwd: repoPath,
      plan: planWithAutomatedVerification([rejectedCommand]),
      config,
      telemetry
    });

    expect(report.ok).toBe(false);
    expect(
      report.commands.map(({ command, exit_code, stdout, stderr }) => ({
        command,
        exit_code,
        stdout,
        stderr
      }))
    ).toEqual([
      {
        command: "git diff --check",
        exit_code: 0,
        stdout: "",
        stderr: ""
      },
      {
        command: rejectedCommand,
        exit_code: 126,
        stdout: "",
        stderr:
          "Rejected by verifier command policy: Inspection-only commands belong in research/implementation logs or manual verification evidence, not automated pass/fail verification."
      }
    ]);
    expect(report.command_policy_results).toEqual([
      {
        source: "builtin",
        original_command: "git diff --check",
        command: "git diff --check",
        action: "accepted",
        reason: "builtin verifier command accepted as written",
        blocking: false
      },
      {
        source: "plan",
        original_command: rejectedCommand,
        command: null,
        action: "rejected",
        reason:
          "Inspection-only commands belong in research/implementation logs or manual verification evidence, not automated pass/fail verification.",
        blocking: true
      }
    ]);
    expect(report.failed_commands).toEqual([rejectedCommand]);
    expect(
      telemetryEvents.map((event) => (event as { input: { command: string } }).input.command)
    ).toEqual(["git diff --check", "git diff --check"]);
  });

  it("keeps CLI and config commands unmodified during verifier execution", async () => {
    const repoPath = await createFixtureGitRepo();
    const cliCommand = 'node -e "process.exit(0)"';
    const configCommand = 'node -e "process.exit(0)"';

    const cliReport = await runVerifier({
      cwd: repoPath,
      cliCommands: [cliCommand],
      config
    });
    const configReport = await runVerifier({
      cwd: repoPath,
      config: {
        ...config,
        tests: {
          default_commands: [configCommand]
        }
      }
    });

    expect(cliReport.commands.map((result) => result.command)).toEqual([
      "git diff --check",
      cliCommand
    ]);
    expect(cliReport.command_policy_results[1]).toMatchObject({
      source: "cli",
      original_command: cliCommand,
      command: cliCommand,
      action: "accepted"
    });
    expect(configReport.commands.map((result) => result.command)).toEqual([
      "git diff --check",
      configCommand
    ]);
    expect(configReport.command_policy_results[1]).toMatchObject({
      source: "config",
      original_command: configCommand,
      command: configCommand,
      action: "accepted"
    });
  });

  it("infers package test commands from package.json and pnpm lockfiles", async () => {
    const repoPath = await createFixtureGitRepo();
    await writePackageJson(repoPath, {
      scripts: {
        test: 'node -e "process.exit(0)"',
        typecheck: 'node -e "process.exit(0)"',
        lint: 'node -e "process.exit(0)"'
      }
    });
    await writeFile(path.join(repoPath, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");

    expect((await chooseVerifierCommandPlan({ cwd: repoPath })).map(commandSourcePair)).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "pnpm test", source: "inferred" },
      { command: "pnpm run typecheck", source: "inferred" },
      { command: "pnpm run lint", source: "inferred" }
    ]);
  });

  it("uses config default commands instead of inferring package scripts", async () => {
    const repoPath = await createFixtureGitRepo();
    await writePackageJson(repoPath, {
      scripts: {
        test: 'node -e "process.exit(0)"'
      }
    });

    expect(
      (
        await chooseVerifierCommandPlan({
          cwd: repoPath,
          config
        })
      ).map(commandSourcePair)
    ).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm run config", source: "config" }
    ]);
  });

  it("infers go test for Go modules", async () => {
    const repoPath = await createFixtureGitRepo();
    await writeFile(
      path.join(repoPath, "go.mod"),
      "module example.com/fixture\n\ngo 1.22\n",
      "utf8"
    );

    expect((await chooseVerifierCommandPlan({ cwd: repoPath })).map(commandSourcePair)).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "go test ./...", source: "inferred" }
    ]);
  });

  it("uses configured forbidden path patterns during risk detection", async () => {
    const repoPath = await createFixtureGitRepo();
    await mkdir(path.join(repoPath, "secrets"), { recursive: true });
    await writeFile(path.join(repoPath, "secrets", "fixture.txt"), "not actually secret\n", "utf8");
    await runRequired("git add secrets/fixture.txt", repoPath);

    const report = await runVerifier({
      cwd: repoPath,
      config: {
        ...config,
        limits: {
          ...config.limits,
          forbidden_paths: ["secrets/**"]
        }
      }
    });

    expect(report.risk_flags).toContain("forbidden_path_changed");
    expect(report.blocking_risk_flags).toContain("forbidden_path_changed");
    expect(report.ok).toBe(false);
  });

  it("records dependency changes as nonblocking when configured", async () => {
    const repoPath = await createFixtureGitRepo();
    await writeFile(
      path.join(repoPath, "package.json"),
      '{"dependencies":{"left-pad":"1.3.0"}}\n',
      "utf8"
    );
    await runRequired("git add package.json", repoPath);

    const report = await runVerifier({
      cwd: repoPath,
      config: {
        ...config,
        tests: {
          default_commands: []
        },
        limits: {
          ...config.limits,
          stop_on_new_dependency: false
        }
      }
    });

    expect(report.risk_flags).toEqual(["new_dependency"]);
    expect(report.blocking_risk_flags).toEqual([]);
    expect(report.nonblocking_risk_flags).toEqual(["new_dependency"]);
    expect(report.risk_findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          flag: "new_dependency",
          path: "package.json",
          blocking: false
        })
      ])
    );
    expect(report.ok).toBe(true);
  });

  it("keeps inferred command sources when risk flags are present", async () => {
    const repoPath = await createFixtureGitRepo();
    await writePackageJson(repoPath, {
      scripts: {
        test: 'node -e "process.exit(0)"'
      }
    });
    await writeFile(path.join(repoPath, ".env"), "PLACEHOLDER=1\n", "utf8");
    await runRequired("git add package.json .env", repoPath);
    await runRequired("git commit -m verifier-risk-source-fixture", repoPath);
    await writeFile(path.join(repoPath, ".env"), "PLACEHOLDER=2\n", "utf8");

    const report = await runVerifier({
      cwd: repoPath,
      config: {
        ...config,
        tests: {
          default_commands: []
        }
      }
    });

    expect(report.risk_flags).toContain("forbidden_path_changed");
    expect(report.blocking_risk_flags).toContain("forbidden_path_changed");
    expect(report.command_sources.map(commandSourcePair)).toEqual([
      { command: "git diff --check", source: "builtin" },
      { command: "npm test", source: "inferred" }
    ]);
  });

  it("keeps secret-like additions blocking regardless of other policy toggles", async () => {
    const repoPath = await createFixtureGitRepo();
    await writeFile(
      path.join(repoPath, "README.md"),
      "# Fixture\n\nAPI_KEY=12345678901234567890\n",
      "utf8"
    );

    const report = await runVerifier({
      cwd: repoPath,
      config: {
        ...config,
        limits: {
          ...config.limits,
          stop_on_new_dependency: false,
          stop_on_lockfile_change: false,
          stop_on_migration: false,
          stop_on_auth_or_payment_change: false,
          stop_on_large_diff: false,
          stop_on_forbidden_path: false
        }
      }
    });

    expect(report.risk_flags).toEqual(["secrets_detected"]);
    expect(report.blocking_risk_flags).toEqual(["secrets_detected"]);
    expect(report.nonblocking_risk_flags).toEqual([]);
    expect(JSON.stringify(report.risk_findings)).not.toContain("12345678901234567890");
    expect(report.ok).toBe(false);
  });
});

function commandSourcePair(selection: { command: string; source: string }) {
  return {
    command: selection.command,
    source: selection.source
  };
}

function planWithManualVerification(manualVerification: string[]): ImplementationPlan {
  return {
    ...plan,
    phases: [
      {
        ...plan.phases[0],
        automated_verification: [],
        manual_verification: manualVerification
      }
    ]
  };
}

function planWithAutomatedVerification(automatedVerification: string[]): ImplementationPlan {
  return {
    ...plan,
    phases: [
      {
        ...plan.phases[0],
        automated_verification: automatedVerification,
        manual_verification: []
      }
    ]
  };
}

async function writePackageJson(repoPath: string, packageJson: unknown): Promise<void> {
  await writeFile(
    path.join(repoPath, "package.json"),
    `${JSON.stringify(packageJson, null, 2)}\n`,
    "utf8"
  );
}

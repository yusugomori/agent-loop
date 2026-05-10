import { access, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { APP_SERVER_METHODS } from "../src/codex/protocol.js";
import { runCommand, shellQuote } from "../src/utils/exec.js";
import { createMinimalFixtureGitRepo } from "./helpers/gitRepo.js";

const repoRoot = process.cwd();

type WorkflowStateLike = Record<string, unknown>;

type ProtocolEventLike = {
  type?: string;
  message?: {
    method?: string;
    params?: {
      sandboxPolicy?: {
        type?: string;
      };
      approvalPolicy?: string;
    };
  };
};

describe("CLI", () => {
  it("rejects mutually exclusive input options", async () => {
    const result = await runCommand({
      command: "pnpm agent-loop run --task a --requirements b.md",
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "exactly one of --requirements or --task is required"
    );
  });

  it("prints a readable error for a missing target repository", async () => {
    const missingRepoPath = path.join(repoRoot, `.missing-agent-loop-repo-${process.pid}`);

    const result = await runCommand({
      command: `pnpm agent-loop run --repo ${shellQuote(missingRepoPath)} --task "Update greeting"`,
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`Repository not found: ${missingRepoPath}`);
    expect(result.stderr).not.toContain("ENOENT");
    expect(result.stderr).not.toContain("ArtifactStore.create");
  });

  it("dry-run fixture completes through the CLI", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });

    const result = await runCommand({
      command: `pnpm agent-loop run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --dry-run --no-worktree`,
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Status: dry_run_complete");
    expect(result.stdout).toContain("Run directory:");
    expect(result.stderr).toContain("[run]");
    expect(result.stderr).toContain("[phase] Requirements");
    expect(result.stderr).toContain("[phase] Research");
    expect(result.stderr).toContain("[phase] Planning");
    expect(result.stderr).toContain("[phase] Plan Review");
    expect(result.stderr).not.toContain("phase.started");
    expect(result.stderr).not.toContain("Agent turn started");

    const runDir = extractRunDir(result.stdout);
    const status = await runCommand({
      command: `pnpm agent-loop status ${shellQuote(runDir)} --json`,
      cwd: repoRoot
    });

    expect(status.exitCode).toBe(0);
    const snapshot = JSON.parse(extractJson(status.stdout)) as {
      runDir: string;
      state: { status: string };
      artifactAvailability: { requirements: boolean; plan: boolean };
      latest: { requirements: { title: string } | null };
    };
    expect(snapshot.runDir).toBe(runDir);
    expect(snapshot.state.status).toBe("dry_run_complete");
    expect(snapshot.artifactAvailability.requirements).toBe(true);
    expect(snapshot.artifactAvailability.plan).toBe(true);
    expect(snapshot.latest.requirements?.title).toBe("Update greeting");
  });

  it("supports yolo mode from the CLI, records protocol, and reports it in status", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });

    const run = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --dry-run --no-worktree --quiet --yolo --debug-protocol`
      ),
      cwd: repoRoot
    });
    expect(run.exitCode).toBe(0);

    const runDir = extractRunDir(run.stdout);
    const state = JSON.parse(await readFile(path.join(runDir, "state.json"), "utf8")) as {
      agent_loop_mode?: string;
    };
    expect(state.agent_loop_mode).toBe("yolo");
    const protocolEvents = await readProtocolEvents(runDir);
    const turnStartEvents = protocolEvents.filter(
      (event) =>
        event.type === "app_server_client_request" &&
        event.message?.method === APP_SERVER_METHODS.turnStart
    );
    expect(turnStartEvents.length).toBeGreaterThan(0);
    for (const event of turnStartEvents) {
      expect(event.message?.params).toEqual(
        expect.objectContaining({
          sandboxPolicy: {
            type: "dangerFullAccess"
          },
          approvalPolicy: "never"
        })
      );
    }

    const status = await runCommand({
      command: agentLoop(`status ${shellQuote(runDir)}`),
      cwd: repoRoot
    });
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Agent mode: yolo");
  });

  it("rejects yolo mode when combined with --mode default", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();

    const result = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --dry-run --no-worktree --yolo --mode default`
      ),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "--yolo cannot be combined with --mode default"
    );
  });

  it("supports quiet and JSON progress log modes", async () => {
    const quietRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });
    const quiet = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(quietRepo)} --task "Update greeting" --dry-run --no-worktree --quiet`
      ),
      cwd: repoRoot
    });

    expect(quiet.exitCode).toBe(0);
    expect(quiet.stdout).toContain("Status: dry_run_complete");
    expect(quiet.stderr).not.toContain("[phase]");

    const jsonRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });
    const json = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(jsonRepo)} --task "Update greeting" --dry-run --no-worktree --log-format json`
      ),
      cwd: repoRoot
    });
    const stderrEvents = json.stderr
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { type?: string });

    expect(json.exitCode).toBe(0);
    expect(stderrEvents.map((event) => event.type)).toEqual(
      expect.arrayContaining(["run.started", "phase.started", "run.completed"])
    );
  });

  it("shows suppressed progress detail at debug log level", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });

    const result = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --dry-run --no-worktree --log-level debug`
      ),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("[phase] Requirements");
    expect(result.stderr).toContain("Agent turn started");
  });

  it("--otel-console writes span records to stderr without changing stdout", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });

    const result = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --dry-run --no-worktree --quiet --otel-console`
      ),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Status: dry_run_complete");
    expect(result.stdout).toContain("Run directory:");
    expect(result.stderr).toContain('"type":"otel.console.span.started"');
    expect(result.stderr).toContain('"type":"otel.console.span.ended"');
    expect(result.stderr).toContain('"name":"agent_loop.run"');
  });

  it("--config affects a run through fake app-server configuration", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const customConfig = path.join(fixtureRepo, "custom-agent-loop.yml");
    await writeFile(
      customConfig,
      [
        "paths:",
        "  run_root: configured-runs",
        "app_server:",
        `  fake_script: ${path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")}`
      ].join("\n"),
      "utf8"
    );

    const result = await runCommand({
      command: `pnpm agent-loop run --repo ${shellQuote(fixtureRepo)} --config ${shellQuote(customConfig)} --task "Update greeting" --dry-run --no-worktree --quiet`,
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Status: dry_run_complete");
    expect(extractRunDir(result.stdout)).toContain(path.join(fixtureRepo, "configured-runs"));
  });

  it("status exits non-zero for a missing run", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();

    const result = await runCommand({
      command: `pnpm agent-loop status missing-run --repo ${shellQuote(fixtureRepo)}`,
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain("Run not found: missing-run");
  });

  it("status prints a human-readable latest run snapshot", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150050-status-human",
      status: "done"
    });

    const result = await runCommand({
      command: agentLoop(`status --repo ${shellQuote(fixtureRepo)}`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Run: 20260507-150050-status-human");
    expect(result.stdout).toContain("Status: done");
    expect(result.stdout).toContain("Current phase: none");
    expect(result.stdout).toContain(
      `Final patch: ${path.join(run.runDir, "final.patch")} (missing)`
    );
  });

  it("status --events summarizes structured progress events", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(repoRoot, "test", "fixtures", "fake-app-server", "dry-run.json")
    });
    const run = await runCommand({
      command: agentLoop(
        `run --repo ${shellQuote(fixtureRepo)} --task "Update greeting" --dry-run --no-worktree --quiet`
      ),
      cwd: repoRoot
    });
    const runDir = extractRunDir(run.stdout);

    const result = await runCommand({
      command: agentLoop(`status ${shellQuote(runDir)} --events 5`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Events:");
    expect(result.stdout).toContain("run completed status=dry_run_complete");
  });

  it("status --events summarizes heartbeats and falls back for legacy events", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150075-status-events",
      status: "running"
    });
    const store = ArtifactStore.open(run.runDir);
    await store.appendEvent({
      timestamp: "2026-05-07T15:07:00.000Z",
      level: "info",
      type: "phase.heartbeat",
      run_id: "20260507-150075-status-events",
      phase: "implementer",
      message: "implementer still running",
      attributes: {
        elapsed_ms: 90000,
        latest_activity: "editing README.md"
      }
    });
    await store.appendEvent({
      timestamp: "2026-05-07T15:07:01.000Z",
      type: "legacy.event",
      method: "legacy/method",
      message: "legacy message"
    });

    const result = await runCommand({
      command: agentLoop(`status ${shellQuote(run.runDir)} --events 5`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      'still in Implementation elapsed=1m30s latest="editing README.md"'
    );
    expect(result.stdout).toContain(
      'type=legacy.event method=legacy/method message="legacy message"'
    );
  });

  it("diff --final prints a fixture final.patch", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150000-final-diff",
      status: "done",
      finalPatch: "diff --git a/README.md b/README.md\n+updated\n"
    });

    const result = await runCommand({
      command: agentLoop(`diff ${shellQuote(run.runDir)} --final`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("diff --git a/README.md b/README.md");
    expect(result.stdout).toContain("+updated");
  });

  it("diff --current --name-only reads the recorded worktree", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    await writeFile(path.join(fixtureRepo, "README.md"), "# Minimal Fixture\n\nUpdated.\n", "utf8");
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150100-current-diff",
      status: "done"
    });

    const result = await runCommand({
      command: agentLoop(`diff ${shellQuote(run.runDir)} --current --name-only`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("README.md");
  });

  it("diff --summary prints a current diff summary", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    await writeFile(
      path.join(fixtureRepo, "README.md"),
      "# Minimal Fixture\n\nSummary diff.\n",
      "utf8"
    );
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150150-summary-diff",
      status: "done"
    });

    const result = await runCommand({
      command: agentLoop(`diff ${shellQuote(run.runDir)} --summary`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("## Changed files");
    expect(result.stdout).toContain("- README.md");
    expect(result.stdout).toContain("## Diff stats");
  });

  it("status and diff expose workstream lane artifacts", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150175-workstream-cli",
      status: "lanes_ready"
    });
    const store = ArtifactStore.open(run.runDir);
    await store.updateState<WorkflowStateLike>({
      workflow_mode: "workstream",
      lane_count: 1,
      lanes: [
        {
          lane_id: "workstream-1",
          status: "passed",
          attempts: 1,
          worktree_path: path.join(fixtureRepo, ".agent-loop", "worktrees", "lane")
        }
      ],
      integration: {
        status: "not_started",
        attempts: 0
      }
    });
    await store.writeJsonArtifact("lane-plan", { mode: "workstream", lane_count: 1, lanes: [] });
    await store.writeJsonArtifact("lane-evaluation", { lane_count: 1, lanes: [] });
    await store.writeTextArtifact(
      "lanes/workstream-1/patch.diff",
      "diff --git a/lane.txt b/lane.txt\n+lane\n"
    );

    const status = await runCommand({
      command: agentLoop(`status ${shellQuote(run.runDir)}`),
      cwd: repoRoot
    });
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Workflow mode: workstream");
    expect(status.stdout).toContain("workstream-1: passed attempts=1");
    expect(status.stdout).toContain("lane plan: yes");
    expect(status.stdout).toContain("lane artifacts: 1");

    const diff = await runCommand({
      command: agentLoop(`diff ${shellQuote(run.runDir)} --lane 1`),
      cwd: repoRoot
    });
    expect(diff.exitCode).toBe(0);
    expect(diff.stdout).toContain("diff --git a/lane.txt b/lane.txt");
    expect(diff.stdout).toContain("+lane");
  });

  it("diff --lane rejects sequential runs", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150176-sequential-lane-diff",
      status: "done"
    });

    const result = await runCommand({
      command: agentLoop(`diff ${shellQuote(run.runDir)} --lane 1`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("--lane requires a workstream run");
  });

  it("commit creates a local commit and records commit metadata", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    await writeFile(
      path.join(fixtureRepo, "README.md"),
      "# Minimal Fixture\n\nCommitted.\n",
      "utf8"
    );
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150200-commit",
      status: "done",
      requirementsTitle: "Commit greeting"
    });

    const result = await runCommand({
      command: agentLoop(`commit ${shellQuote(run.runDir)} --json`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    const output = JSON.parse(extractJson(result.stdout)) as {
      sha: string;
      message: string;
      runDir: string;
    };
    expect(output.runDir).toBe(run.runDir);
    expect(output.sha).toHaveLength(40);
    expect(output.message).toBe("Commit greeting");

    const subject = await runCommand({
      command: "git log -1 --pretty=%s",
      cwd: fixtureRepo
    });
    expect(subject.stdout.trim()).toBe("Commit greeting");
    const state = JSON.parse(await readFile(run.stateFile, "utf8")) as {
      commit_sha?: string;
      commit_message?: string;
    };
    expect(state.commit_sha).toBe(output.sha);
    expect(state.commit_message).toBe("Commit greeting");
  });

  it("commit refuses unfinished runs by default", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    await writeFile(
      path.join(fixtureRepo, "README.md"),
      "# Minimal Fixture\n\nUnfinished.\n",
      "utf8"
    );
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150300-unfinished",
      status: "plan_ready"
    });
    const headBefore = await gitHead(fixtureRepo);

    const result = await runCommand({
      command: agentLoop(`commit ${shellQuote(run.runDir)}`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "Run status is plan_ready; use --allow-stopped to commit anyway"
    );
    expect(await gitHead(fixtureRepo)).toBe(headBefore);
  });

  it("commit refuses stopped workstream runs even with --allow-stopped", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150325-workstream-stopped",
      status: "stopped"
    });
    await ArtifactStore.open(run.runDir).updateState<WorkflowStateLike>({
      workflow_mode: "workstream",
      integration: {
        status: "failed",
        attempts: 1,
        worktree_path: fixtureRepo
      },
      final_worktree_path: fixtureRepo
    });
    const headBefore = await gitHead(fixtureRepo);

    const result = await runCommand({
      command: agentLoop(`commit ${shellQuote(run.runDir)} --allow-stopped`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "Workstream runs can only be committed after status is done"
    );
    expect(await gitHead(fixtureRepo)).toBe(headBefore);
  });

  it("clean without a target exits non-zero", async () => {
    const result = await runCommand({
      command: agentLoop("clean"),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "clean requires a run target, --all, or --older-than-days"
    );
  });

  it("clean --dry-run reports planned removals without deleting the run", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150350-clean-dry-run",
      status: "done"
    });

    const result = await runCommand({
      command: agentLoop(`clean ${shellQuote(run.runDir)} --dry-run`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Run: 20260507-150350-clean-dry-run");
    expect(result.stdout).toContain("Dry run: yes");
    expect(result.stdout).toContain(run.runDir);
    await expect(access(run.stateFile)).resolves.toBeUndefined();
  });

  it("clean removes a run directory through the CLI", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo();
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150360-clean-cli",
      status: "done"
    });

    const result = await runCommand({
      command: agentLoop(`clean ${shellQuote(run.runDir)}`),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Run: 20260507-150360-clean-cli");
    expect(result.stdout).toContain("Removed:");
    await expect(access(run.runDir)).rejects.toThrow();
    await expect(access(fixtureRepo)).resolves.toBeUndefined();
  });

  it("resume continues a persisted dry-run through the CLI", async () => {
    const fixtureRepo = await createMinimalFixtureGitRepo({
      fakeScriptPath: path.join(
        repoRoot,
        "test",
        "fixtures",
        "fake-app-server",
        "resume-happy-path.json"
      )
    });
    const run = await createCliRun(fixtureRepo, {
      runId: "20260507-150400-resume-cli",
      status: "dry_run_complete",
      includeResumeArtifacts: true
    });

    const result = await runCommand({
      command: agentLoop(
        `resume ${shellQuote(run.runDir)} --repo ${shellQuote(fixtureRepo)} --quiet`
      ),
      cwd: repoRoot
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Status: done");
    expect(await readdir(path.join(run.runDir, "artifacts"))).toEqual(
      expect.arrayContaining(["implementation-1.json", "verification-1.json", "review-1.json"])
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

async function readProtocolEvents(runDir: string): Promise<ProtocolEventLike[]> {
  const content = await readFile(path.join(runDir, "protocol-events.jsonl"), "utf8");
  return content
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ProtocolEventLike);
}

function extractJson(output: string): string {
  const start = output.indexOf("{");
  if (start === -1) {
    throw new Error(`JSON object not found in output:\n${output}`);
  }
  return output.slice(start);
}

function agentLoop(args: string): string {
  return `pnpm --silent agent-loop ${args}`;
}

async function createCliRun(
  repoPath: string,
  options: {
    runId: string;
    status: string;
    requirementsTitle?: string;
    finalPatch?: string;
    includeResumeArtifacts?: boolean;
  }
): Promise<{ runDir: string; stateFile: string }> {
  const store = await ArtifactStore.create({
    runRoot: path.join(repoPath, ".agent-loop", "runs"),
    runId: options.runId
  });
  await store.writeInput(`# ${options.requirementsTitle ?? "Update greeting"}\n`);
  await store.writeState({
    run_id: options.runId,
    status: options.status,
    attempt: 1,
    plan_attempt: 1,
    repo_root: repoPath,
    worktree_path: repoPath,
    worktree_created: false
  });
  await store.writeJsonArtifact("requirements", requirements(options.requirementsTitle));
  if (options.includeResumeArtifacts) {
    await store.writeJsonArtifact("research", research());
  }
  await store.writeJsonArtifact("plan", plan());
  if (options.includeResumeArtifacts) {
    await store.writeJsonArtifact("plan-review-initial", planReviewApproved());
    await store.writeJsonArtifact("execution-policy-initial", executionPolicy());
  }
  if (options.finalPatch !== undefined) {
    await store.writeFinalPatch(options.finalPatch);
  }
  return {
    runDir: store.paths.runDir,
    stateFile: store.paths.stateFile
  };
}

function requirements(title = "Update greeting") {
  return {
    title,
    summary: "Update the greeting.",
    goals: ["Update greeting"],
    non_goals: [],
    acceptance_criteria: [{ id: "AC-1", description: "Greeting is updated" }],
    constraints: [],
    test_commands: [],
    risk: "low",
    open_questions: []
  };
}

function research() {
  return {
    subagent_effective_count: 0,
    subagent_roles: [],
    relevant_files: [{ path: "README.md", reason: "Contains the greeting" }],
    existing_patterns: ["Simple Markdown content"],
    planning_inputs: ["Update README.md only"],
    test_commands: [],
    risks: [],
    unknowns: []
  };
}

function plan() {
  return {
    title: "Update greeting plan",
    overview: "Change greeting text.",
    current_state: ["Greeting exists"],
    desired_end_state: ["Greeting updated"],
    out_of_scope: [],
    phases: [
      {
        id: "P1",
        title: "Update greeting",
        changes_required: [{ file: "README.md", changes: "Update greeting text" }],
        automated_verification: [],
        manual_verification: [],
        success_criteria: ["Greeting updated"]
      }
    ],
    risks: [],
    open_questions: [],
    markdown: "# Update greeting plan\n"
  };
}

function planReviewApproved() {
  return {
    verdict: "approved",
    summary: "Plan approved",
    findings: [],
    next_action: "implement"
  };
}

function executionPolicy() {
  return {
    implementer_turn_mode: "single_turn",
    context_strategy: "full_plan",
    max_phase_attempts: 2,
    reason: "Single phase fixture plan"
  };
}

async function gitHead(repoPath: string): Promise<string> {
  const result = await runCommand({
    command: "git rev-parse HEAD",
    cwd: repoPath
  });
  expect(result.exitCode).toBe(0);
  return result.stdout.trim();
}

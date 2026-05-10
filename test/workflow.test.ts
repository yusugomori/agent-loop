import { readdir, readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import {
  FakeAppServerClient,
  type FakeRequestRecord,
  type FakeScriptEntry
} from "../src/codex/FakeAppServerClient.js";
import { APP_SERVER_METHODS } from "../src/codex/protocol.js";
import type { AgentLoopEvent } from "../src/observability/events.js";
import { InProcessRunEventHub } from "../src/observe/index.js";
import type {
  ImplementationPlan,
  ImplementationReport,
  IntegrationReport,
  LanePlan,
  PlanReviewDecision,
  RequirementSpec,
  ResearchBrief,
  ReviewDecision,
  VerificationReport
} from "../src/schemas/index.js";
import { runCommand } from "../src/utils/exec.js";
import { fileTextCheckCommand } from "../src/verifier/portableCommands.js";
import { createRunId } from "../src/workflow/runId.js";
import {
  type RunAgentLoopInput,
  resumeAgentLoop,
  runAgentLoop
} from "../src/workflow/runWorkflow.js";
import { createFixtureGitRepo, createMinimalFixtureGitRepo } from "./helpers/gitRepo.js";

describe("runAgentLoop workflow", () => {
  it("dry-run stops after requirements, research, plan, and plan gate", async () => {
    const repo = await createFixtureGitRepo("agent-loop-dry-run-");
    const client = fakeClient([requirements(), research(), plan(), planReviewApproved()]);

    const result = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("dry_run_complete");
    await expectArtifacts(result.runDir, [
      "requirements.json",
      "research.json",
      "plan.json",
      "plan.md",
      "plan-review-initial.json",
      "execution-policy-initial.json"
    ]);
    expect(turnPrompts(client).some((prompt) => prompt.includes("Implementation Attempt"))).toBe(
      false
    );
    expect(await readStateStatus(result.runDir)).toBe("dry_run_complete");
    const events = await readEvents(result.runDir);
    const types = events.map((event) => event.type);
    expect(types).toEqual(
      expect.arrayContaining([
        "run.started",
        "phase.started",
        "phase.completed",
        "artifact.written",
        "decision.made",
        "run.completed"
      ])
    );
    expect(indexOfPhase(events, "phase.started", "requirements")).toBeLessThan(
      indexOfPhase(events, "phase.completed", "requirements")
    );
    expect(indexOfPhase(events, "phase.started", "planner")).toBeLessThan(
      indexOfPhase(events, "phase.started", "plan_reviewer")
    );
    expect(events.at(-1)).toMatchObject({
      type: "run.completed",
      attributes: {
        status: "dry_run_complete"
      }
    });
  });

  it("streams fake app-server dry-run events to injected in-process sinks", async () => {
    const repo = await createMinimalFixtureGitRepo({
      prefix: "agent-loop-extra-sink-"
    });
    const now = fixedNow();
    const runId = createRunId({ title: "Update greeting" }, now);
    const hub = new InProcessRunEventHub();
    const observedEvents: AgentLoopEvent[] = [];
    const unrelatedEvents: AgentLoopEvent[] = [];
    const subscription = hub.subscribe(runId, (event) => {
      observedEvents.push(event);
    });
    const unrelatedSubscription = hub.subscribe("different-run", (event) => {
      unrelatedEvents.push(event);
    });

    const result = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      now,
      eventSinks: [{ sink: hub, level: "trace" }]
    });

    subscription.dispose();
    unrelatedSubscription.dispose();

    expect(result.status).toBe("dry_run_complete");
    expect(hub.subscriberCount()).toBe(0);
    expect(unrelatedEvents).toEqual([]);
    expect(observedEvents.every((event) => event.run_id === runId)).toBe(true);
    expect(observedEvents.map((event) => event.type)).toEqual(
      expect.arrayContaining(["run.started", "phase.started", "phase.completed", "run.completed"])
    );
    expect(
      observedEvents.some(
        (event) => event.type === "phase.started" && event.phase === "requirements"
      )
    ).toBe(true);
    expect(observedEvents.at(-1)).toMatchObject({
      type: "run.completed",
      attributes: {
        status: "dry_run_complete"
      }
    });
  });

  it("contains injected sink failures during fake app-server dry-run", async () => {
    const repo = await createMinimalFixtureGitRepo({
      prefix: "agent-loop-failing-sink-"
    });

    const result = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      now: fixedNow(),
      eventSinks: [
        {
          sink: {
            emit() {
              throw new Error("extra sink failed");
            }
          },
          level: "trace"
        }
      ]
    });

    expect(result.status).toBe("dry_run_complete");
    const events = await readEvents(result.runDir);
    expect(events.at(-1)).toMatchObject({
      type: "run.completed",
      attributes: {
        status: "dry_run_complete"
      }
    });
  });

  it("uses external sandbox by default for app-server phase turns", async () => {
    const repo = await createFixtureGitRepo("agent-loop-sandbox-");
    const client = fakeClient([requirements(), research(), plan(), planReviewApproved()]);

    await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client,
      now: fixedNow()
    });

    const turnRequests = client.requests.filter(
      (request) => request.method === APP_SERVER_METHODS.turnStart
    );
    expect(turnRequests.map((request) => request.params)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sandboxPolicy: {
            type: "externalSandbox",
            networkAccess: "restricted"
          }
        })
      ])
    );
  });

  it("uses danger full access for app-server turns in YOLO mode", async () => {
    const repo = await createFixtureGitRepo("agent-loop-yolo-sandbox-");
    const client = fakeClient([requirements(), research(), plan(), planReviewApproved()]);

    const result = await runAgentLoop(baseInput(repo, { mode: "yolo", dryRun: true }), {
      client,
      now: fixedNow()
    });

    expectDangerFullAccessTurns(turnStartRequests(client));
    const events = await readEvents(result.runDir);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "yolo_mode.enabled",
          level: "warn",
          attributes: expect.objectContaining({
            agent_loop_mode: "yolo",
            sandbox_policy: "dangerFullAccess",
            approval_policy: "never"
          })
        })
      ])
    );
  });

  it("uses danger full access for workstream lane, integration, and final review turns in YOLO mode", async () => {
    const repo = await createFixtureGitRepo("agent-loop-yolo-workstream-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "parallelism:",
        "  global_max_active_agents: 1",
        "  fail_on_cap_exceeded: false",
        ""
      ].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m yolo-workstream-fixture", cwd: repo })).exitCode
    ).toBe(0);
    const client = fakeClient([
      requirements(),
      research(),
      plan("YOLO workstream plan"),
      planReviewApproved(),
      lanePlan(),
      implementation("lane 1 yolo implemented"),
      reviewApproved(),
      implementation("lane 2 yolo implemented"),
      reviewApproved(),
      integrationReport(),
      reviewApproved(),
      "YOLO workstream workflow done."
    ]);

    const result = await runAgentLoop(baseInput(repo, { mode: "yolo", useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async ({ cwd, laneId }) => {
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/lane-one.txt`, "one\n", "utf8");
        }
        if (laneId === "workstream-2") {
          await writeFile(`${cwd}/lane-two.txt`, "two\n", "utf8");
        }
        return verificationReport(true);
      }
    });

    expect(result.status).toBe("done");
    expectDangerFullAccessTurnForPrompt(client, "Lane Planning Phase");
    expectDangerFullAccessTurnForPrompt(client, "Lane Implementation workstream-1");
    expectDangerFullAccessTurnForPrompt(client, "Lane Review Normalization workstream-1");
    expectDangerFullAccessTurnForPrompt(client, "Lane Implementation workstream-2");
    expectDangerFullAccessTurnForPrompt(client, "Lane Review Normalization workstream-2");
    expectDangerFullAccessTurnForPrompt(client, "Integration Attempt");
    expectDangerFullAccessTurnForPrompt(client, "Final Review Normalization");
  });

  it("revises the plan before implementation when automated verification is policy-rejected", async () => {
    const repo = await createFixtureGitRepo("agent-loop-plan-policy-revise-");
    const client = fakeClient([
      requirements(),
      research(),
      plan("Unsupported verification plan", [], ["jq . package.json"]),
      plan("Revised verification plan"),
      planReviewApproved("approved after deterministic revision"),
      implementation(),
      reviewApproved(),
      "Workflow done after deterministic plan verification revision."
    ]);

    const result = await runAgentLoop(baseInput(repo), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "Planning Phase")).toBe(2);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(1);
    expect(countPrompts(client, "Implementation Attempt")).toBe(1);
    const initialReview = JSON.parse(
      await readFile(`${result.runDir}/artifacts/plan-review-initial.json`, "utf8")
    ) as PlanReviewDecision;
    expect(initialReview).toMatchObject({
      verdict: "revise",
      next_action: "revise_plan"
    });
    expect(initialReview.findings[0]).toMatchObject({
      severity: "major",
      issue: expect.stringContaining("jq . package.json"),
      required_change: expect.stringContaining("manual_verification")
    });
  });

  it("passes Plan Gate when automated verification can be normalized", async () => {
    const repo = await createFixtureGitRepo("agent-loop-plan-policy-normalized-");
    const client = fakeClient([
      requirements(),
      research(),
      plan(
        "Supported normalized verification plan",
        [],
        ['rg -q --fixed-strings -- "Fixture" README.md']
      ),
      planReviewApproved(),
      implementation(),
      reviewApproved(),
      "Workflow done with normalized verification."
    ]);

    const result = await runAgentLoop(baseInput(repo), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "Planning Phase")).toBe(1);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(1);
    const review = JSON.parse(
      await readFile(`${result.runDir}/artifacts/plan-review-initial.json`, "utf8")
    ) as PlanReviewDecision;
    expect(review.verdict).toBe("approved");
  });

  it("passes Plan Gate for pnpm test when package script exists", async () => {
    const repo = await createFixtureGitRepo("agent-loop-plan-policy-pnpm-");
    await writeFile(
      `${repo}/package.json`,
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
      "utf8"
    );
    const client = fakeClient([
      requirements(),
      research(),
      plan("Package verification plan", [], ["pnpm test"]),
      planReviewApproved()
    ]);

    const result = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("dry_run_complete");
    expect(countPrompts(client, "Planning Phase")).toBe(1);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(1);
    const review = JSON.parse(
      await readFile(`${result.runDir}/artifacts/plan-review-initial.json`, "utf8")
    ) as PlanReviewDecision;
    expect(review.verdict).toBe("approved");
  });

  it("full fake workflow reaches done and writes final.patch plus summary.md", async () => {
    const repo = await createFixtureGitRepo("agent-loop-done-");
    const client = fakeClient([
      requirements(),
      research(),
      plan(),
      planReviewApproved(),
      implementation(),
      reviewApproved(),
      "Workflow done."
    ]);

    const result = await runAgentLoop(baseInput(repo), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    expect(await readFile(`${result.runDir}/final.patch`, "utf8")).toBe("");
    expect(await readFile(`${result.runDir}/summary.md`, "utf8")).toContain("Workflow done.");
    await expectArtifacts(result.runDir, [
      "implementation-1.json",
      "verification-1.json",
      "review-1.json"
    ]);
    const events = await readEvents(result.runDir);
    const turnPhases = events
      .filter((event) => event.type === "agent.turn.started")
      .map((event) => event.phase);
    expect(turnPhases).toEqual(
      expect.arrayContaining([
        "requirements",
        "researcher",
        "planner",
        "plan_reviewer",
        "implementer",
        "reviewer",
        "summarizer"
      ])
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "verifier.command.completed",
          phase: "verifier",
          attributes: expect.objectContaining({
            command: "git diff --check",
            exit_code: 0
          })
        })
      ])
    );
  });

  it("fallback summary lists substituted and unresolved manual verification", async () => {
    const repo = await createFixtureGitRepo("agent-loop-manual-verification-summary-");
    const client = fakeClient([
      requirements(),
      research(),
      plan("Manual verification plan", [
        'Confirm README.md contains "Fixture".',
        "Confirm the UI feels clear on mobile."
      ]),
      planReviewApproved(),
      implementation(),
      reviewApproved(),
      { ignored: "non-string summarizer output triggers fallback summary" }
    ]);

    const result = await runAgentLoop(baseInput(repo), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    const verification = JSON.parse(
      await readFile(`${result.runDir}/artifacts/verification-1.json`, "utf8")
    ) as VerificationReport;
    expect(verification.manual_verification_results.map((manual) => manual.status)).toEqual([
      "substituted",
      "unresolved"
    ]);
    const summary = await readFile(`${result.runDir}/summary.md`, "utf8");
    expect(summary).toContain("## Manual Verification");
    expect(summary).toContain("Substituted:");
    expect(summary).toContain('- [P1] Confirm README.md contains "Fixture".');
    expect(summary).toContain(
      fileTextCheckCommand({
        filePath: "README.md",
        text: "Fixture",
        shouldContain: true
      })
    );
    expect(summary).toContain("Unresolved:");
    expect(summary).toContain("- [P1] Confirm the UI feels clear on mobile.");
  });

  it("workstream mode runs lane planning, lanes, integration, and final review", async () => {
    const repo = await createFixtureGitRepo("agent-loop-workstream-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "parallelism:",
        "  global_max_active_agents: 1",
        "  fail_on_cap_exceeded: false",
        ""
      ].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    await writeFile(
      `${repo}/package.json`,
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
      "utf8"
    );
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m workstream-fixture", cwd: repo })).exitCode
    ).toBe(0);
    const workstreamLanePlan = lanePlan();
    workstreamLanePlan.lanes[0].verification_hints = [
      "Verify lane-one.txt contains `one`.",
      "pnpm test -- test/lane-one.test.ts"
    ];
    const verifierInputs: Array<{
      laneId?: string;
      cliCommands?: string[];
      laneCommands?: string[];
    }> = [];
    const client = fakeClient([
      requirements(),
      research(),
      plan("Workstream plan"),
      planReviewApproved(),
      workstreamLanePlan,
      implementation("lane 1 implemented"),
      reviewApproved(),
      implementation("lane 2 implemented"),
      reviewApproved(),
      integrationReport(),
      reviewApproved(),
      "Workstream workflow done."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async ({ cwd, laneId, cliCommands, laneCommands }) => {
        verifierInputs.push({ laneId, cliCommands, laneCommands });
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/lane-one.txt`, "one\n", "utf8");
        }
        if (laneId === "workstream-2") {
          await writeFile(`${cwd}/lane-two.txt`, "two\n", "utf8");
        }
        return verificationReport(true);
      }
    });

    expect(result.status).toBe("done");
    const state = JSON.parse(await readFile(`${result.runDir}/state.json`, "utf8")) as {
      workflow_mode?: string;
      status?: string;
      lanes?: Array<{ lane_id: string; status: string; worktree_path?: string }>;
      integration?: { status: string; worktree_path?: string };
      final_worktree_path?: string;
    };
    expect(state.workflow_mode).toBe("workstream");
    expect(state.status).toBe("done");
    expect(state.lanes?.map((lane) => [lane.lane_id, lane.status])).toEqual([
      ["workstream-1", "passed"],
      ["workstream-2", "passed"]
    ]);
    expect(state.integration?.status).toBe("completed");
    expect(state.final_worktree_path).toBeTruthy();
    expect(await readFile(`${result.runDir}/artifacts/lane-plan.json`, "utf8")).toContain(
      "workstream-1"
    );
    expect(await readFile(`${result.runDir}/artifacts/lane-evaluation.json`, "utf8")).toContain(
      "lanes/workstream-1/patch.diff"
    );
    expect(await readFile(`${result.runDir}/artifacts/integration.json`, "utf8")).toContain(
      "integrated"
    );
    expect(await readFile(`${result.runDir}/artifacts/review-final.json`, "utf8")).toContain(
      "Approved"
    );
    expect(await readFile(`${result.runDir}/final.patch`, "utf8")).toContain("lane-one.txt");
    expect(await readFile(`${result.runDir}/final.patch`, "utf8")).toContain("lane-two.txt");
    expect(turnPrompts(client).some((prompt) => prompt.includes("Lane Planning Phase"))).toBe(true);
    expect(
      turnPrompts(client).filter((prompt) => prompt.includes("Lane Implementation workstream-"))
    ).toHaveLength(2);
    expect(turnPrompts(client).some((prompt) => prompt.includes("Integration Attempt"))).toBe(true);
    expect(verifierInputs.find((input) => input.laneId === "workstream-1")).toMatchObject({
      cliCommands: undefined,
      laneCommands: ["pnpm test -- test/lane-one.test.ts"]
    });

    const events = await readEvents(result.runDir);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        "lane.plan.started",
        "lane.plan.completed",
        "lane.started",
        "lane.completed",
        "integration.started",
        "integration.completed",
        "final_gate.started",
        "final_gate.completed",
        "agent.activity"
      ])
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: "warn",
          type: "agent.activity",
          message: expect.stringContaining("queued execution")
        })
      ])
    );
  });

  it("repairs lane plans before implementation when lane verification hints are policy-rejected", async () => {
    const repo = await createFixtureGitRepo("agent-loop-lane-policy-repair-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      ["implementation:", "  lane_count: 2", "  max_lane_count: 2", ""].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/README.md`, "# Fixture\n\nHello.\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m lane-policy-repair", cwd: repo })).exitCode
    ).toBe(0);
    const verifierInputs: Array<{ laneId?: string; laneCommands?: string[] }> = [];
    const client = fakeClient([
      requirements(),
      research(),
      plan("Single file workstream plan"),
      planReviewApproved(),
      invalidLaneVerificationPlan(),
      singleLanePlan(['rg -q --fixed-strings -- "Hello from agent-loop." README.md']),
      implementation("README lane implemented"),
      reviewApproved(),
      integrationReport({
        applied_lanes: ["workstream-1"],
        changed_files: ["README.md"]
      }),
      reviewApproved(),
      "Lane policy repaired workflow done."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async ({ cwd, laneId, laneCommands }) => {
        verifierInputs.push({ laneId, laneCommands });
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/README.md`, "# Fixture\n\nHello from agent-loop.\n", "utf8");
        }
        return verificationReport(true);
      }
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "Lane Planning Phase")).toBe(2);
    expect(countPrompts(client, "Lane Implementation workstream-")).toBe(1);
    expect(turnPrompts(client).find((prompt) => prompt.includes("Lane Planning Phase"))).toContain(
      "Produce exactly 1 lane(s)"
    );
    expect(verifierInputs.find((input) => input.laneId === "workstream-1")).toMatchObject({
      laneCommands: ['rg -q --fixed-strings -- "Hello from agent-loop." README.md']
    });
    const policy = await readFile(
      `${result.runDir}/artifacts/lane-verification-policy.json`,
      "utf8"
    );
    expect(policy).toContain("normalized");
    const events = await readEvents(result.runDir);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["lane.plan.policy_checked", "lane.plan.revision_requested"])
    );
  });

  it("stops before lane implementation when lane plan verification policy repair is exhausted", async () => {
    const repo = await createFixtureGitRepo("agent-loop-lane-policy-invalid-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      ["implementation:", "  lane_count: 2", "  max_lane_count: 2", ""].join("\n"),
      "utf8"
    );
    const client = fakeClient([
      requirements(),
      research(),
      plan("Invalid lane policy plan"),
      planReviewApproved(),
      invalidLaneVerificationPlan(),
      invalidLaneVerificationPlan(),
      "Stopped for invalid lane plan."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true, maxPlanRevisions: 2 }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("stopped");
    expect(countPrompts(client, "Lane Implementation workstream-")).toBe(0);
    const review = JSON.parse(
      await readFile(`${result.runDir}/artifacts/review-final.json`, "utf8")
    ) as ReviewDecision;
    expect(review.summary).toBe("Lane plan invalid: unsupported lane verification commands");
    const state = JSON.parse(await readFile(`${result.runDir}/state.json`, "utf8")) as {
      resume_point?: string;
      stop_reason?: string;
    };
    expect(state.resume_point).toBe("lane_plan");
    expect(state.stop_reason).toBe("Lane plan invalid: unsupported lane verification commands");
    const policy = await readFile(
      `${result.runDir}/artifacts/lane-verification-policy.json`,
      "utf8"
    );
    expect(policy).toContain("rejected");
    const events = await readEvents(result.runDir);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["lane.plan.policy_checked", "lane.plan.invalid"])
    );
  });

  it("resumes a lane-plan-invalid stop by running fresh lane planning before implementation", async () => {
    const repo = await createFixtureGitRepo("agent-loop-lane-policy-resume-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      ["implementation:", "  lane_count: 2", "  max_lane_count: 2", ""].join("\n"),
      "utf8"
    );
    const stopped = await runAgentLoop(
      baseInput(repo, { useWorktree: true, maxPlanRevisions: 1 }),
      {
        client: fakeClient([
          requirements(),
          research(),
          plan("Invalid lane policy resume plan"),
          planReviewApproved(),
          invalidLaneVerificationPlan(),
          "Stopped for invalid lane plan."
        ]),
        now: fixedNow()
      }
    );

    const resumeClient = fakeClient([
      singleLanePlan(['rg -q --fixed-strings -- "Hello from agent-loop." README.md']),
      implementation("resumed README lane"),
      reviewApproved(),
      integrationReport({
        applied_lanes: ["workstream-1"],
        changed_files: ["README.md"]
      }),
      reviewApproved(),
      "Resumed after lane policy repair."
    ]);
    const resumed = await resumeAgentLoop(
      {
        run: stopped.runDir,
        repo,
        maxIterations: 3,
        tests: [],
        logLevel: "silent"
      },
      {
        client: resumeClient,
        now: fixedNow(),
        verifier: async ({ cwd, laneId }) => {
          if (laneId === "workstream-1") {
            await writeFile(`${cwd}/README.md`, "# Fixture\n\nHello from agent-loop.\n", "utf8");
          }
          return verificationReport(true);
        }
      }
    );

    expect(resumed.status).toBe("done");
    expect(countPrompts(resumeClient, "Lane Planning Phase")).toBe(1);
    expect(countPrompts(resumeClient, "Lane Implementation workstream-")).toBe(1);
  });

  it("classifies runtime lane verifier policy rejection separately from ordinary lane failure", async () => {
    const repo = await createFixtureGitRepo("agent-loop-lane-policy-runtime-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "  max_lane_attempts: 1",
        ""
      ].join("\n"),
      "utf8"
    );
    const client = fakeClient([
      requirements(),
      research(),
      plan("Runtime lane policy rejection plan"),
      planReviewApproved(),
      singleLanePlan(),
      implementation("runtime policy failure lane"),
      reviewApproved(),
      "Stopped for runtime policy rejection."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async () =>
        verificationReport(false, {
          failed_commands: ["git diff --name-only"],
          command_policy_results: [
            {
              source: "lane",
              original_command: "git diff --name-only",
              command: null,
              action: "rejected",
              reason:
                "Inspection-only commands belong in research/implementation logs or manual verification evidence, not automated pass/fail verification.",
              blocking: true
            }
          ]
        })
    });

    expect(result.status).toBe("stopped");
    const review = JSON.parse(
      await readFile(`${result.runDir}/artifacts/review-final.json`, "utf8")
    ) as ReviewDecision;
    expect(review.summary).toBe(
      "Required workstream lane verification policy failed: workstream-1"
    );
  });

  it("workstream required lane retry exhaustion stops before integration", async () => {
    const repo = await createFixtureGitRepo("agent-loop-workstream-lane-stop-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "parallelism:",
        "  global_max_active_agents: 1",
        "  fail_on_cap_exceeded: false",
        ""
      ].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m workstream-lane-stop", cwd: repo })).exitCode
    ).toBe(0);
    const client = fakeClient([
      requirements(),
      research(),
      plan("Workstream stop plan"),
      planReviewApproved(),
      lanePlan(),
      implementation("lane 1 first attempt"),
      reviewChangesRequested(),
      implementation("lane 1 second attempt"),
      reviewChangesRequested(),
      implementation("lane 2 implemented"),
      reviewApproved(),
      "Stopped before integration."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async () => verificationReport(true)
    });

    expect(result.status).toBe("stopped");
    const state = JSON.parse(await readFile(`${result.runDir}/state.json`, "utf8")) as {
      status?: string;
      lanes?: Array<{ lane_id: string; status: string; attempts: number }>;
      integration?: { status: string };
    };
    expect(state.status).toBe("stopped");
    expect(state.lanes?.map((lane) => [lane.lane_id, lane.status, lane.attempts])).toEqual([
      ["workstream-1", "failed", 2],
      ["workstream-2", "passed", 1]
    ]);
    expect(state.integration?.status).toBe("not_started");
    await expect(readFile(`${result.runDir}/final.patch`, "utf8")).rejects.toThrow();
    expect(countPrompts(client, "Lane Implementation workstream-1")).toBe(2);
    expect(countPrompts(client, "Lane Implementation workstream-2")).toBe(1);
    expect(countPrompts(client, "Integration Attempt")).toBe(0);
    const summary = await readFile(`${result.runDir}/summary.md`, "utf8");
    expect(summary).toContain("# Workstream Stop Handoff");
    expect(summary).toContain("## Stop reason");
    expect(summary).toContain("Resume point: lane");
    expect(summary).toContain("artifacts/lanes/workstream-1/review.json");
  });

  it("resumes integration_running without treating applied lane patches as conflicts", async () => {
    const repo = await createFixtureGitRepo("agent-loop-workstream-integration-resume-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      ["implementation:", "  lane_count: 2", "  max_lane_count: 2", ""].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m workstream-integration-resume", cwd: repo }))
        .exitCode
    ).toBe(0);

    const firstRun = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client: fakeClient([
        requirements(),
        research(),
        plan("Workstream integration resume plan"),
        planReviewApproved(),
        lanePlan(),
        implementation("lane 1 implemented"),
        implementation("lane 2 implemented"),
        reviewApproved(),
        reviewApproved(),
        integrationReport(),
        reviewApproved(),
        "Initial workstream workflow done."
      ]),
      now: fixedNow(),
      verifier: async ({ cwd, laneId }) => {
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/lane-one.txt`, "one\n", "utf8");
        }
        if (laneId === "workstream-2") {
          await writeFile(`${cwd}/lane-two.txt`, "two\n", "utf8");
        }
        return verificationReport(true);
      }
    });
    const store = ArtifactStore.open(firstRun.runDir);
    const state = JSON.parse(await readFile(`${firstRun.runDir}/state.json`, "utf8")) as {
      integration?: { worktree_path?: string };
    };
    const integrationWorktree = state.integration?.worktree_path;
    if (!integrationWorktree) {
      throw new Error("Expected integration worktree path");
    }
    await store.updateState({
      status: "integration_running",
      integration: {
        status: "running",
        attempts: 0,
        worktree_path: integrationWorktree
      },
      final_worktree_path: integrationWorktree,
      worktree_path: integrationWorktree
    });

    const resumeClient = fakeClient([
      integrationReport(),
      reviewApproved(),
      "Resumed integration workflow done."
    ]);
    const resumed = await resumeAgentLoop(
      {
        run: firstRun.runDir,
        repo,
        maxIterations: 3,
        tests: [],
        logLevel: "silent"
      },
      {
        client: resumeClient,
        now: fixedNow(),
        verifier: async () => verificationReport(true)
      }
    );

    expect(resumed.status).toBe("done");
    expect(countPrompts(resumeClient, "Lane Implementation workstream-")).toBe(0);
    const integration = JSON.parse(
      await readFile(`${resumed.runDir}/artifacts/integration.json`, "utf8")
    ) as IntegrationReport;
    expect(integration.status).toBe("integrated");
    expect(integration.conflicts).toEqual([]);
  });

  it("skips failed optional workstream lanes and still integrates required lanes", async () => {
    const repo = await createFixtureGitRepo("agent-loop-workstream-optional-lane-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "parallelism:",
        "  global_max_active_agents: 1",
        "  fail_on_cap_exceeded: false",
        ""
      ].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m workstream-optional-lane", cwd: repo })).exitCode
    ).toBe(0);
    const client = fakeClient([
      requirements(),
      research(),
      plan("Workstream optional lane plan"),
      planReviewApproved(),
      optionalLanePlan(),
      implementation("required lane implemented"),
      reviewApproved(),
      implementation("optional lane first attempt"),
      reviewChangesRequested(),
      implementation("optional lane second attempt"),
      reviewChangesRequested(),
      integrationReport({
        applied_lanes: ["workstream-1"],
        skipped_lanes: ["workstream-2"],
        changed_files: ["lane-one.txt"]
      }),
      reviewApproved(),
      "Optional lane skipped and required lane integrated."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async ({ cwd, laneId }) => {
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/lane-one.txt`, "one\n", "utf8");
        }
        if (laneId === "workstream-2") {
          await writeFile(`${cwd}/lane-two.txt`, "two\n", "utf8");
        }
        return verificationReport(true);
      }
    });

    expect(result.status).toBe("done");
    const state = JSON.parse(await readFile(`${result.runDir}/state.json`, "utf8")) as {
      lanes?: Array<{ lane_id: string; status: string }>;
    };
    expect(state.lanes?.map((lane) => [lane.lane_id, lane.status])).toEqual([
      ["workstream-1", "passed"],
      ["workstream-2", "skipped"]
    ]);
    const evaluation = JSON.parse(
      await readFile(`${result.runDir}/artifacts/lane-evaluation.json`, "utf8")
    ) as { integration_inputs: string[] };
    expect(evaluation.integration_inputs).toEqual(["lanes/workstream-1/patch.diff"]);
  });

  it("stops workstream runs before final review when final verifier blocks", async () => {
    const repo = await createFixtureGitRepo("agent-loop-workstream-final-risk-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "parallelism:",
        "  global_max_active_agents: 1",
        "  fail_on_cap_exceeded: false",
        ""
      ].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m workstream-final-risk", cwd: repo })).exitCode
    ).toBe(0);
    const client = fakeClient([
      requirements(),
      research(),
      plan("Workstream final risk plan"),
      planReviewApproved(),
      lanePlan(),
      implementation("lane 1 implemented"),
      reviewApproved(),
      implementation("lane 2 implemented"),
      reviewApproved(),
      integrationReport(),
      "Stopped by final verifier risk."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true }), {
      client,
      now: fixedNow(),
      verifier: async ({ cwd, laneId }) => {
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/lane-one.txt`, "one\n", "utf8");
        }
        if (laneId === "workstream-2") {
          await writeFile(`${cwd}/lane-two.txt`, "two\n", "utf8");
        }
        if (!laneId) {
          return verificationReport(false, {
            failed_commands: [],
            risk_flags: ["large_diff"],
            blocking_risk_flags: ["large_diff"],
            risk_findings: [
              {
                flag: "large_diff",
                path: null,
                reason: "final integration diff exceeded policy",
                blocking: true
              }
            ]
          });
        }
        return verificationReport(true);
      }
    });

    expect(result.status).toBe("stopped");
    expect(countPrompts(client, "Final Review Normalization")).toBe(0);
    const review = JSON.parse(
      await readFile(`${result.runDir}/artifacts/review-final.json`, "utf8")
    );
    expect(review.summary).toContain("Verifier blocked the final run");
    const summary = await readFile(`${result.runDir}/summary.md`, "utf8");
    expect(summary).toContain("# Workstream Stop Handoff");
    expect(summary).toContain("Resume point: integration");
  });

  it("workstream final review needs_plan reruns planning and fresh lane turns", async () => {
    const repo = await createFixtureGitRepo("agent-loop-workstream-needs-plan-");
    await writeFile(
      `${repo}/.agent-loop/config.yml`,
      [
        "implementation:",
        "  lane_count: 2",
        "  max_lane_count: 2",
        "parallelism:",
        "  global_max_active_agents: 1",
        "  fail_on_cap_exceeded: false",
        ""
      ].join("\n"),
      "utf8"
    );
    await writeFile(`${repo}/lane-one.txt`, "initial\n", "utf8");
    await writeFile(`${repo}/lane-two.txt`, "initial\n", "utf8");
    expect((await runCommand({ command: "git add .", cwd: repo })).exitCode).toBe(0);
    expect(
      (await runCommand({ command: "git commit -m workstream-needs-plan", cwd: repo })).exitCode
    ).toBe(0);
    const client = fakeClient([
      requirements(),
      research(),
      plan("initial workstream plan"),
      planReviewApproved(),
      lanePlan(),
      implementation("lane 1 first plan"),
      reviewApproved(),
      implementation("lane 2 first plan"),
      reviewApproved(),
      integrationReport(),
      reviewNeedsPlan(),
      plan("revised workstream plan"),
      planReviewApproved("revised approved"),
      lanePlan(),
      implementation("lane 1 revised plan"),
      reviewApproved(),
      implementation("lane 2 revised plan"),
      reviewApproved(),
      integrationReport(),
      reviewApproved(),
      "Done after workstream replanning."
    ]);

    const result = await runAgentLoop(baseInput(repo, { useWorktree: true, maxIterations: 2 }), {
      client,
      now: fixedNow(),
      verifier: async ({ cwd, laneId }) => {
        if (laneId === "workstream-1") {
          await writeFile(`${cwd}/lane-one.txt`, "one\n", "utf8");
        }
        if (laneId === "workstream-2") {
          await writeFile(`${cwd}/lane-two.txt`, "two\n", "utf8");
        }
        return verificationReport(true);
      }
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "# Planning Phase")).toBe(2);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(2);
    expect(countPrompts(client, "Lane Planning Phase")).toBe(2);
    expect(countPrompts(client, "Lane Implementation workstream-")).toBe(4);
    expect(countPrompts(client, "Integration Attempt")).toBe(2);
  });

  it("stops before reviewer when verifier reports a blocking risk", async () => {
    const repo = await createFixtureGitRepo("agent-loop-risk-stop-");
    const client = fakeClient([
      requirements(),
      research(),
      plan(),
      planReviewApproved(),
      implementation(),
      "Stopped by deterministic verifier risk gate."
    ]);

    const result = await runAgentLoop(baseInput(repo), {
      client,
      now: fixedNow(),
      verifier: async () =>
        verificationReport(false, {
          failed_commands: [],
          risk_flags: ["secrets_detected"],
          blocking_risk_flags: ["secrets_detected"],
          risk_findings: [
            {
              flag: "secrets_detected",
              path: "README.md",
              reason: "README.md contains a secret-like added line",
              blocking: true
            }
          ]
        })
    });

    expect(result.status).toBe("stopped");
    expect(
      client.requests.some((request) => request.method === APP_SERVER_METHODS.reviewStart)
    ).toBe(false);
    const review = JSON.parse(await readFile(`${result.runDir}/artifacts/review-1.json`, "utf8"));
    expect(review).toMatchObject({
      verdict: "stop",
      summary: "Verifier blocked the run: secrets_detected",
      blockers: [
        {
          file: "README.md",
          issue: "README.md contains a secret-like added line"
        }
      ]
    });
  });

  it("changes_requested loops back to Implementer", async () => {
    const repo = await createFixtureGitRepo("agent-loop-changes-");
    const client = fakeClient([
      requirements(),
      research(),
      plan(),
      planReviewApproved(),
      implementation("first"),
      reviewChangesRequested(),
      implementation("second"),
      reviewApproved(),
      "Approved after changes."
    ]);

    const result = await runAgentLoop(baseInput(repo, { maxIterations: 2 }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    await expectArtifacts(result.runDir, ["implementation-1.json", "implementation-2.json"]);
    expect(countPrompts(client, "Implementation Attempt")).toBe(2);
  });

  it("needs_plan reruns Planner and Plan Gate", async () => {
    const repo = await createFixtureGitRepo("agent-loop-needs-plan-");
    const client = fakeClient([
      requirements(),
      research(),
      plan("initial plan"),
      planReviewApproved(),
      implementation("first"),
      reviewNeedsPlan(),
      plan("revised plan"),
      planReviewApproved("revised approved"),
      implementation("second"),
      reviewApproved(),
      "Done after replanning."
    ]);

    const result = await runAgentLoop(baseInput(repo, { maxIterations: 2 }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "Planning Phase")).toBe(2);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(2);
    expect(countPrompts(client, "Research Phase")).toBe(1);
  });

  it("needs_research reruns Researcher, Planner, and Plan Gate", async () => {
    const repo = await createFixtureGitRepo("agent-loop-needs-research-");
    const client = fakeClient([
      requirements(),
      research("initial research"),
      plan(),
      planReviewApproved(),
      implementation("first"),
      reviewNeedsResearch(),
      research("second research"),
      plan("replanned after research"),
      planReviewApproved("approved after research"),
      implementation("second"),
      reviewApproved(),
      "Done after research."
    ]);

    const result = await runAgentLoop(baseInput(repo, { maxIterations: 2 }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "Research Phase")).toBe(2);
    expect(countPrompts(client, "Planning Phase")).toBe(2);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(2);
    expect(countPrompts(client, "Requirements Phase")).toBe(1);
  });

  it("needs_requirements reruns the full read-only front half", async () => {
    const repo = await createFixtureGitRepo("agent-loop-needs-requirements-");
    const client = fakeClient([
      requirements("initial requirements"),
      research("initial research"),
      plan(),
      planReviewApproved(),
      implementation("first"),
      reviewNeedsRequirements(),
      requirements("second requirements"),
      research("second research"),
      plan("replanned after requirements"),
      planReviewApproved("approved after requirements"),
      implementation("second"),
      reviewApproved(),
      "Done after requirements."
    ]);

    const result = await runAgentLoop(baseInput(repo, { maxIterations: 2 }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("done");
    expect(countPrompts(client, "Requirements Phase")).toBe(2);
    expect(countPrompts(client, "Research Phase")).toBe(2);
    expect(countPrompts(client, "Planning Phase")).toBe(2);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(2);
  });

  it("max_iterations stops deterministically", async () => {
    const repo = await createFixtureGitRepo("agent-loop-max-iterations-");
    const client = fakeClient([
      requirements(),
      research(),
      plan(),
      planReviewApproved(),
      implementation(),
      reviewChangesRequested(),
      "Stopped at max iterations."
    ]);

    const result = await runAgentLoop(baseInput(repo, { maxIterations: 1 }), {
      client,
      now: fixedNow()
    });

    expect(result.status).toBe("max_iterations_reached");
    expect(await readStateStatus(result.runDir)).toBe("max_iterations_reached");
    expect(await readFile(`${result.runDir}/summary.md`, "utf8")).toContain(
      "Stopped at max iterations."
    );
  });

  it("max_plan_revisions stops deterministically", async () => {
    const repo = await createFixtureGitRepo("agent-loop-max-plan-");
    const client = fakeClient([requirements(), research(), plan(), planReviewRevise()]);

    const result = await runAgentLoop(
      baseInput(repo, {
        dryRun: true,
        maxPlanRevisions: 1
      }),
      {
        client,
        now: fixedNow()
      }
    );

    expect(result.status).toBe("max_plan_revisions_reached");
    expect(await readStateStatus(result.runDir)).toBe("max_plan_revisions_reached");
    expect(countPrompts(client, "Planning Phase")).toBe(1);
    expect(countPrompts(client, "Plan Gate Phase")).toBe(1);
  });

  it("auto-commit commits done runs only", async () => {
    const doneRepo = await createMinimalFixtureGitRepo({
      prefix: "agent-loop-auto-commit-done-"
    });
    const doneInitialHead = await gitHead(doneRepo);
    const doneClient = fakeClient([
      requirements(),
      research(),
      plan(),
      planReviewApproved(),
      implementation(),
      reviewApproved(),
      "Workflow done."
    ]);

    const doneResult = await runAgentLoop(baseInput(doneRepo, { autoCommit: true }), {
      client: doneClient,
      now: fixedNow(),
      verifier: async () => {
        await writeFile(`${doneRepo}/README.md`, "# Fixture\n\nchanged\n", "utf8");
        return verificationReport(true);
      }
    });

    expect(doneResult.status).toBe("done");
    const doneState = await readState(doneResult.runDir);
    expect(doneState.commit_sha).toHaveLength(40);
    expect(doneState.commit_message).toBe("Update greeting");
    expect(await gitHead(doneRepo)).not.toBe(doneInitialHead);
    expect(await gitStatus(doneRepo)).toBe("");

    const stoppedRepo = await createMinimalFixtureGitRepo({
      prefix: "agent-loop-auto-commit-stopped-"
    });
    const stoppedInitialHead = await gitHead(stoppedRepo);
    const stoppedClient = fakeClient([
      requirements(),
      research(),
      plan(),
      planReviewApproved(),
      implementation(),
      reviewChangesRequested(),
      "Stopped at max iterations."
    ]);

    const stoppedResult = await runAgentLoop(
      baseInput(stoppedRepo, { autoCommit: true, maxIterations: 1 }),
      {
        client: stoppedClient,
        now: fixedNow(),
        verifier: async () => {
          await writeFile(`${stoppedRepo}/README.md`, "# Fixture\n\nchanged\n", "utf8");
          return verificationReport(true);
        }
      }
    );

    expect(stoppedResult.status).toBe("max_iterations_reached");
    const stoppedState = await readState(stoppedResult.runDir);
    expect(stoppedState.commit_sha).toBeUndefined();
    expect(await gitHead(stoppedRepo)).toBe(stoppedInitialHead);
    expect(await gitStatus(stoppedRepo)).toContain("README.md");
  });

  it("resumes a dry-run run through implementation to done", async () => {
    const repo = await createFixtureGitRepo("agent-loop-resume-dry-run-");
    const dryRunClient = fakeClient([requirements(), research(), plan(), planReviewApproved()]);
    const dryRun = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client: dryRunClient,
      now: fixedNow()
    });

    const resumeClient = fakeClient([
      implementation("resumed implementation"),
      reviewApproved(),
      "Resumed workflow done."
    ]);
    const result = await resumeAgentLoop(
      {
        run: dryRun.runDir,
        repo,
        maxIterations: 3,
        tests: [],
        logLevel: "silent"
      },
      {
        client: resumeClient,
        now: fixedNow()
      }
    );

    expect(result.status).toBe("done");
    await expectArtifacts(result.runDir, [
      "implementation-1.json",
      "verification-1.json",
      "review-1.json"
    ]);
    expect(countPrompts(resumeClient, "Requirements Phase")).toBe(0);
    expect(countPrompts(resumeClient, "Research Phase")).toBe(0);
    expect(countPrompts(resumeClient, "Planning Phase")).toBe(0);
    expect(countPrompts(resumeClient, "Implementation Attempt 1")).toBe(1);
  });

  it("resume can override the effective mode to YOLO", async () => {
    const repo = await createFixtureGitRepo("agent-loop-resume-yolo-");
    const dryRun = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client: fakeClient([requirements(), research(), plan(), planReviewApproved()]),
      now: fixedNow()
    });
    const resumeClient = fakeClient([
      implementation("resumed yolo implementation"),
      reviewApproved(),
      "Resumed YOLO workflow done."
    ]);

    const result = await resumeAgentLoop(
      {
        run: dryRun.runDir,
        repo,
        mode: "yolo",
        maxIterations: 3,
        tests: [],
        network: false,
        autoCommit: false,
        dryRun: false,
        force: false,
        logLevel: "silent"
      },
      {
        client: resumeClient,
        now: fixedNow()
      }
    );

    expect(result.status).toBe("done");
    const turnRequests = resumeClient.requests.filter(
      (request) => request.method === APP_SERVER_METHODS.turnStart
    );
    expect(turnRequests.length).toBeGreaterThan(0);
    for (const request of turnRequests) {
      expect(request.params).toEqual(
        expect.objectContaining({
          sandboxPolicy: {
            type: "dangerFullAccess"
          },
          approvalPolicy: "never"
        })
      );
    }
    const state = await readState(result.runDir);
    expect(state.agent_loop_mode).toBe("yolo");
    const events = await readEvents(result.runDir);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "yolo_mode.enabled",
          level: "warn"
        })
      ])
    );
  });

  it("resumes review_running from existing implementation and verification", async () => {
    const repo = await createFixtureGitRepo("agent-loop-resume-review-");
    const dryRun = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client: fakeClient([requirements(), research(), plan(), planReviewApproved()]),
      now: fixedNow()
    });
    const store = ArtifactStore.open(dryRun.runDir);
    await store.writeJsonArtifact("implementation-1", implementation("existing implementation"));
    await store.writeJsonArtifact("verification-1", verificationReport(true));
    await store.updateState({
      status: "review_running",
      attempt: 1
    });

    const resumeClient = fakeClient([reviewApproved(), "Reviewed existing implementation."]);
    const result = await resumeAgentLoop(
      {
        run: dryRun.runDir,
        repo,
        maxIterations: 3,
        tests: [],
        logLevel: "silent"
      },
      {
        client: resumeClient,
        now: fixedNow()
      }
    );

    expect(result.status).toBe("done");
    expect(countPrompts(resumeClient, "Requirements Phase")).toBe(0);
    expect(countPrompts(resumeClient, "Implementation Attempt")).toBe(0);
    await expectArtifacts(result.runDir, [
      "implementation-1.json",
      "verification-1.json",
      "review-1.json"
    ]);
  });

  it("refuses done runs by default and reports missing artifacts clearly", async () => {
    const repo = await createFixtureGitRepo("agent-loop-resume-refuse-");
    const dryRun = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client: fakeClient([requirements(), research(), plan(), planReviewApproved()]),
      now: fixedNow()
    });
    await ArtifactStore.open(dryRun.runDir).updateState({
      status: "done"
    });

    await expect(
      resumeAgentLoop({
        run: dryRun.runDir,
        repo,
        logLevel: "silent"
      })
    ).rejects.toThrow(/already done/);

    const incompleteStore = await ArtifactStore.create({
      runRoot: `${repo}/.agent-loop/runs`,
      runId: "20260507-153100-incomplete-resume"
    });
    await incompleteStore.writeInput("# Incomplete resume\n");
    await incompleteStore.writeState({
      run_id: "20260507-153100-incomplete-resume",
      status: "dry_run_complete",
      attempt: 0,
      plan_attempt: 1,
      repo_root: repo,
      worktree_path: repo,
      worktree_created: false
    });

    await expect(
      resumeAgentLoop({
        run: incompleteStore.paths.runDir,
        repo,
        logLevel: "silent"
      })
    ).rejects.toThrow(/missing required artifacts: requirements\.json/);
  });

  it("force resume appends new implementation artifacts", async () => {
    const repo = await createFixtureGitRepo("agent-loop-resume-force-");
    const dryRun = await runAgentLoop(baseInput(repo, { dryRun: true }), {
      client: fakeClient([requirements(), research(), plan(), planReviewApproved()]),
      now: fixedNow()
    });
    const store = ArtifactStore.open(dryRun.runDir);
    await store.writeJsonArtifact("implementation-1", implementation("first implementation"));
    await store.writeJsonArtifact("verification-1", verificationReport(false));
    await store.writeJsonArtifact("review-1", reviewChangesRequested());
    await store.updateState({
      status: "stopped",
      attempt: 1
    });

    const result = await resumeAgentLoop(
      {
        run: dryRun.runDir,
        repo,
        force: true,
        maxIterations: 2,
        tests: [],
        logLevel: "silent"
      },
      {
        client: fakeClient([
          implementation("second implementation"),
          reviewApproved(),
          "Forced resume done."
        ]),
        now: fixedNow()
      }
    );

    expect(result.status).toBe("done");
    await expectArtifacts(result.runDir, [
      "implementation-1.json",
      "implementation-2.json",
      "verification-1.json",
      "verification-2.json",
      "review-1.json",
      "review-2.json"
    ]);
  });
});

function baseInput(repo: string, overrides: Partial<RunAgentLoopInput> = {}): RunAgentLoopInput {
  return {
    repo,
    task: "Update greeting",
    maxIterations: 3,
    maxPlanRevisions: 3,
    tests: [],
    useWorktree: false,
    network: false,
    autoCommit: false,
    dryRun: false,
    logLevel: "silent",
    ...overrides
  };
}

function fakeClient(outputs: unknown[]): FakeAppServerClient {
  let turnIndex = 0;
  const turns = outputs.map((output): FakeScriptEntry => {
    turnIndex += 1;
    const turnId = `turn-${turnIndex}`;
    return {
      result: {
        turnId
      },
      notifications: [
        {
          method: APP_SERVER_METHODS.turnCompleted,
          params: {
            turnId,
            structuredOutput: output
          }
        }
      ]
    };
  });

  return new FakeAppServerClient({
    script: {
      [APP_SERVER_METHODS.turnStart]: turns
    }
  });
}

function fixedNow(): Date {
  return new Date(Date.UTC(2026, 4, 7, 15, 30, 0));
}

function requirements(title = "Update greeting"): RequirementSpec {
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

function research(pattern = "Existing greeting pattern"): ResearchBrief {
  return {
    subagent_effective_count: 0,
    subagent_roles: [],
    relevant_files: [{ path: "README.md", reason: "fixture file" }],
    existing_patterns: [pattern],
    planning_inputs: [],
    test_commands: [],
    risks: [],
    unknowns: []
  };
}

function plan(
  title = "Update greeting plan",
  manualVerification: string[] = [],
  automatedVerification: string[] = []
): ImplementationPlan {
  return {
    title,
    overview: "Change greeting text.",
    current_state: ["Greeting exists"],
    desired_end_state: ["Greeting updated"],
    out_of_scope: [],
    phases: [
      {
        id: "P1",
        title: "Update greeting",
        changes_required: [{ file: "README.md", changes: "Update greeting text" }],
        automated_verification: automatedVerification,
        manual_verification: manualVerification,
        success_criteria: ["Greeting updated"]
      }
    ],
    risks: [],
    open_questions: [],
    markdown: `# ${title}\n`
  };
}

function planReviewApproved(summary = "Plan approved"): PlanReviewDecision {
  return {
    verdict: "approved",
    summary,
    findings: [],
    next_action: "implement"
  };
}

function planReviewRevise(): PlanReviewDecision {
  return {
    verdict: "revise",
    summary: "Plan needs revision",
    findings: [{ severity: "major", issue: "Missing steps", required_change: "Add detail" }],
    next_action: "revise_plan"
  };
}

function implementation(summary = "Implemented"): ImplementationReport {
  return {
    summary,
    completed_plan_items: ["P1"],
    changed_files: ["README.md"],
    acceptance_criteria_status: [{ id: "AC-1", status: "implemented", evidence: null }],
    commands_run: [],
    known_issues: [],
    needs_research: false
  };
}

function lanePlan(): LanePlan {
  return {
    mode: "workstream",
    lane_count: 2,
    lanes: [
      {
        lane_id: "workstream-1",
        title: "Lane one",
        summary: "Create lane one file.",
        owned_files: ["lane-one.txt"],
        allowed_touch_points: [],
        dependencies: [],
        optional: false,
        acceptance_criteria_slice: ["AC-1"],
        verification_hints: [],
        conflict_risks: []
      },
      {
        lane_id: "workstream-2",
        title: "Lane two",
        summary: "Create lane two file.",
        owned_files: ["lane-two.txt"],
        allowed_touch_points: [],
        dependencies: [],
        optional: false,
        acceptance_criteria_slice: ["AC-1"],
        verification_hints: [],
        conflict_risks: []
      }
    ]
  };
}

function singleLanePlan(verificationHints: string[] = []): LanePlan {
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

function invalidLaneVerificationPlan(): LanePlan {
  return {
    mode: "workstream",
    lane_count: 2,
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
        verification_hints: ['test "$(sed -n \'3p\' README.md)" = "Hello from agent-loop."'],
        conflict_risks: []
      },
      {
        lane_id: "workstream-2",
        title: "Verification",
        summary: "Inspect diff.",
        owned_files: [],
        allowed_touch_points: [],
        dependencies: ["workstream-1"],
        optional: false,
        acceptance_criteria_slice: ["AC-1"],
        verification_hints: ["git diff --name-only"],
        conflict_risks: []
      }
    ]
  };
}

function optionalLanePlan(): LanePlan {
  const value = lanePlan();
  value.lanes[1] = {
    ...value.lanes[1],
    optional: true
  };
  return value;
}

function integrationReport(
  input: { applied_lanes?: string[]; skipped_lanes?: string[]; changed_files?: string[] } = {}
): IntegrationReport {
  return {
    status: "integrated",
    summary: "Integrated lane patches.",
    applied_lanes: input.applied_lanes ?? ["workstream-1", "workstream-2"],
    skipped_lanes: input.skipped_lanes ?? [],
    conflicts: [],
    changed_files: input.changed_files ?? ["lane-one.txt", "lane-two.txt"],
    commands_run: [],
    remaining_issues: []
  };
}

function reviewApproved(): ReviewDecision {
  return {
    verdict: "approved",
    summary: "Approved",
    subreview_effective_count: 0,
    subreviews: [],
    blockers: [],
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

function reviewChangesRequested(): ReviewDecision {
  return {
    verdict: "changes_requested",
    summary: "Please fix the implementation",
    subreview_effective_count: 0,
    subreviews: [],
    blockers: [{ file: null, issue: "Not enough", required_fix: "Try again" }],
    missing_tests: [],
    next_instructions_for_implementer: ["Try again"]
  };
}

function reviewNeedsPlan(): ReviewDecision {
  return {
    verdict: "needs_plan",
    summary: "Plan needs revision",
    subreview_effective_count: 0,
    subreviews: [],
    blockers: [],
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

function reviewNeedsResearch(): ReviewDecision {
  return {
    verdict: "needs_research",
    summary: "Research is stale",
    subreview_effective_count: 0,
    subreviews: [],
    blockers: [],
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

function reviewNeedsRequirements(): ReviewDecision {
  return {
    verdict: "needs_requirements",
    summary: "Requirements are incomplete",
    subreview_effective_count: 0,
    subreviews: [],
    blockers: [],
    missing_tests: [],
    next_instructions_for_implementer: []
  };
}

async function expectArtifacts(runDir: string, names: string[]): Promise<void> {
  await expect(readdir(`${runDir}/artifacts`)).resolves.toEqual(expect.arrayContaining(names));
}

async function readStateStatus(runDir: string): Promise<string> {
  return (await readState(runDir)).status;
}

async function readState(runDir: string): Promise<{
  status: string;
  agent_loop_mode?: string;
  commit_sha?: string;
  commit_message?: string;
}> {
  return JSON.parse(await readFile(`${runDir}/state.json`, "utf8")) as {
    status: string;
    agent_loop_mode?: string;
    commit_sha?: string;
    commit_message?: string;
  };
}

type PersistedEvent = {
  type?: string;
  level?: string;
  phase?: string;
  attributes?: Record<string, unknown>;
};

async function readEvents(runDir: string): Promise<PersistedEvent[]> {
  const content = await readFile(`${runDir}/events.jsonl`, "utf8");
  return content
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as PersistedEvent);
}

function indexOfPhase(events: PersistedEvent[], type: string, phase: string): number {
  const index = events.findIndex((event) => event.type === type && event.phase === phase);
  if (index === -1) {
    throw new Error(`Missing ${type} for ${phase}`);
  }
  return index;
}

function verificationReport(
  ok: boolean,
  overrides: Partial<VerificationReport> = {}
): VerificationReport {
  return {
    ok,
    commands: [],
    command_sources: [],
    command_policy_results: [],
    failed_commands: ok ? [] : ["npm test"],
    diff_stats: {
      files_changed: 1,
      insertions: 1,
      deletions: 0
    },
    risk_flags: [],
    blocking_risk_flags: [],
    nonblocking_risk_flags: [],
    risk_findings: [],
    manual_verification_results: [],
    ...overrides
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

async function gitStatus(repoPath: string): Promise<string> {
  const result = await runCommand({
    command: "git status --porcelain",
    cwd: repoPath
  });
  expect(result.exitCode).toBe(0);
  return result.stdout.trim();
}

function turnPrompts(client: FakeAppServerClient): string[] {
  return turnStartRequests(client)
    .map((request) => extractPrompt(request))
    .filter((prompt): prompt is string => prompt !== null);
}

function turnStartRequests(client: FakeAppServerClient): FakeRequestRecord[] {
  return client.requests.filter((request) => request.method === APP_SERVER_METHODS.turnStart);
}

function expectDangerFullAccessTurns(requests: FakeRequestRecord[]): void {
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    expect(request.params).toEqual(
      expect.objectContaining({
        sandboxPolicy: {
          type: "dangerFullAccess"
        },
        approvalPolicy: "never"
      })
    );
  }
}

function expectDangerFullAccessTurnForPrompt(
  client: FakeAppServerClient,
  promptPattern: string
): void {
  const request = turnStartRequests(client).find((item) =>
    extractPrompt(item)?.includes(promptPattern)
  );
  expect(request, `missing turn/start prompt containing ${promptPattern}`).toBeDefined();
  expectDangerFullAccessTurns([request as FakeRequestRecord]);
}

function countPrompts(client: FakeAppServerClient, pattern: string): number {
  return turnPrompts(client).filter((prompt) => prompt.includes(pattern)).length;
}

function extractPrompt(request: FakeRequestRecord): string | null {
  const params = request.params;
  if (typeof params !== "object" || params === null || !("input" in params)) {
    return null;
  }
  const input = (params as { input?: unknown }).input;
  if (!Array.isArray(input) || input.length === 0) {
    return null;
  }
  const first = input[0] as { text?: unknown };
  return typeof first.text === "string" ? first.text : null;
}

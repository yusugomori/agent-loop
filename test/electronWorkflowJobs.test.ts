import { describe, expect, it } from "vitest";
import {
  ElectronWorkflowJobs,
  normalizeElectronRunInput,
  validateNewRunInput
} from "../src/electron/workflowJobs.js";
import { InProcessRunEventHub } from "../src/observe/index.js";
import type { ResumeAgentLoopInput, RunAgentLoopInput } from "../src/workflow/runWorkflow.js";

describe("Electron workflow jobs", () => {
  it("validates new runs require exactly one source", () => {
    expect(() =>
      validateNewRunInput({
        ...baseRunInput(),
        task: undefined,
        requirements: undefined
      })
    ).toThrow(/exactly one/i);

    expect(() =>
      validateNewRunInput({
        ...baseRunInput(),
        task: "Update README",
        requirements: "requirements.md"
      })
    ).toThrow(/exactly one/i);

    expect(() =>
      validateNewRunInput({
        ...baseRunInput(),
        maxIterations: 0
      })
    ).toThrow(/positive integer/i);

    expect(() => validateNewRunInput(baseRunInput())).not.toThrow();
  });

  it("prevents duplicate GUI-started runs for the same repo while preserving live sinks", async () => {
    const hub = new InProcessRunEventHub();
    const blocker = deferred<void>();
    let eventSinkHub: unknown;
    const jobs = new ElectronWorkflowJobs({
      liveEventHub: hub,
      runWorkflow: async (input, dependencies) => {
        eventSinkHub = dependencies?.eventSinks?.[0]?.sink;
        await blocker.promise;
        return {
          status: "dry_run_complete",
          runDir: `${input.repo}/.agent-loop/runs/run-1`
        };
      }
    });

    const firstRun = jobs.startRun(baseRunInput());

    await expect(jobs.startRun(baseRunInput())).rejects.toThrow(/already running/i);
    expect(jobs.activeJobCount()).toBe(1);
    expect(eventSinkHub).toBe(hub);

    blocker.resolve(undefined);
    await expect(firstRun).resolves.toMatchObject({
      status: "dry_run_complete"
    });
    expect(jobs.activeJobCount()).toBe(0);
  });

  it("runs GUI no-worktree implementation runs with one lane", async () => {
    let receivedInput: RunAgentLoopInput | undefined;
    const jobs = new ElectronWorkflowJobs({
      liveEventHub: new InProcessRunEventHub(),
      runWorkflow: async (input) => {
        receivedInput = input;
        return {
          status: "done",
          runDir: `${input.repo}/.agent-loop/runs/run-1`
        };
      }
    });

    await expect(
      jobs.startRun(
        baseRunInput({
          dryRun: false,
          useWorktree: false
        })
      )
    ).resolves.toMatchObject({
      status: "done"
    });
    expect(receivedInput?.implementationLaneCount).toBe(1);
  });

  it("leaves dry-run no-worktree inputs unchanged", () => {
    const input = baseRunInput({
      dryRun: true,
      useWorktree: false,
      implementationLaneCount: 2
    });

    expect(normalizeElectronRunInput(input).implementationLaneCount).toBe(2);
  });

  it("prevents duplicate GUI resume jobs for the same run", async () => {
    const blocker = deferred<void>();
    const jobs = new ElectronWorkflowJobs({
      liveEventHub: new InProcessRunEventHub(),
      resumeWorkflow: async (input) => {
        await blocker.promise;
        return {
          status: "done",
          runDir: input.run
        };
      }
    });
    const input = baseResumeInput();
    const firstResume = jobs.resumeRun(input);

    await expect(jobs.resumeRun(input)).rejects.toThrow(/already running/i);
    expect(jobs.activeJobCount()).toBe(1);

    blocker.resolve(undefined);
    await expect(firstResume).resolves.toMatchObject({
      status: "done"
    });
    expect(jobs.activeJobCount()).toBe(0);
  });

  it("passes force through to GUI resume jobs", async () => {
    let receivedInput: ResumeAgentLoopInput | null = null;
    const jobs = new ElectronWorkflowJobs({
      liveEventHub: new InProcessRunEventHub(),
      resumeWorkflow: async (input) => {
        receivedInput = input;
        return {
          status: "done",
          runDir: input.run
        };
      }
    });

    await jobs.resumeRun(baseResumeInput({ force: true }));

    expect(receivedInput?.force).toBe(true);
  });
});

function baseRunInput(overrides: Partial<RunAgentLoopInput> = {}): RunAgentLoopInput {
  return {
    repo: "/tmp/repo",
    task: "Update README",
    maxIterations: 3,
    maxPlanRevisions: 3,
    tests: [],
    useWorktree: true,
    network: false,
    autoCommit: false,
    dryRun: true,
    logLevel: "silent",
    ...overrides
  };
}

function baseResumeInput(overrides: Partial<ResumeAgentLoopInput> = {}): ResumeAgentLoopInput {
  return {
    run: "/tmp/repo/.agent-loop/runs/run-1",
    repo: "/tmp/repo",
    tests: [],
    network: false,
    autoCommit: false,
    dryRun: false,
    force: false,
    logLevel: "silent",
    ...overrides
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

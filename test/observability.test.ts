import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { loadConfig } from "../src/config.js";
import type { AgentLoopEvent } from "../src/observability/events.js";
import {
  formatDuration,
  formatHumanProgressEvent,
  HumanProgressFormatter,
  humanProgressSeverity,
  isLiveProgressEvent
} from "../src/observability/humanFormatter.js";
import { type AgentLoopEventSink, AgentLoopLogger } from "../src/observability/logger.js";
import { sanitizeAttributes, sanitizeText } from "../src/observability/redaction.js";
import { createRunTelemetry } from "../src/observability/runtime.js";
import {
  ConsoleEventSink,
  formatPrettyEvent,
  JsonConsoleEventSink,
  JsonlFileEventSink
} from "../src/observability/sinks.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`);
const CLEAR_LINE = "\r\x1b[2K";

describe("observability", () => {
  it("filters levels, fans out to sinks, and flushes sinks", async () => {
    const infoSink = new MemorySink();
    const debugSink = new MemorySink();
    const logger = new AgentLoopLogger([
      { sink: infoSink, level: "info" },
      { sink: debugSink, level: "debug" }
    ]);

    await logger.emit(event({ level: "debug", type: "agent.activity" }));
    await logger.emit(event({ level: "info", type: "phase.started" }));
    await logger.flush();

    expect(infoSink.events.map((item) => item.type)).toEqual(["phase.started"]);
    expect(debugSink.events.map((item) => item.type)).toEqual(["agent.activity", "phase.started"]);
    expect(infoSink.flushed).toBe(true);
    expect(debugSink.flushed).toBe(true);
  });

  it("formats pretty and JSON console events", () => {
    const prettyLines: string[] = [];
    const jsonLines: string[] = [];
    const sample = event({
      type: "verifier.command.completed",
      phase: "verifier",
      duration_ms: 18200,
      attributes: {
        command: "npm test",
        exit_code: 0
      }
    });

    new ConsoleEventSink((line) => prettyLines.push(line)).emit(sample);
    new JsonConsoleEventSink((line) => jsonLines.push(line)).emit(sample);

    expect(formatPrettyEvent(sample)).toContain("passed: npm test in 18.2s");
    expect(prettyLines[0]).toContain("passed: npm test in 18.2s");
    expect(JSON.parse(jsonLines[0] ?? "{}")).toMatchObject({
      type: "verifier.command.completed",
      phase: "verifier",
      attributes: {
        command: "npm test",
        exit_code: 0
      }
    });
  });

  it("formats phase-centric progress events", () => {
    expect(formatDuration(842)).toBe("842ms");
    expect(formatDuration(10700)).toBe("10.7s");
    expect(formatDuration(134000)).toBe("2m14s");

    expect(
      formatHumanProgressEvent(
        event({
          type: "run.started",
          attributes: { repo: "/workspaces/agent-loop" }
        })
      )
    ).toEqual(["[run] run-1", "      repo=/workspaces/agent-loop"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "yolo_mode.enabled",
          level: "warn",
          message:
            "YOLO mode enabled: Codex turns will use danger-full-access with approval prompts disabled"
        })
      )
    ).toEqual([
      "[warn] YOLO mode enabled: Codex turns will use danger-full-access with approval prompts disabled"
    ]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "phase.started",
          phase: "implementer",
          agent: "agent-loop-implementer",
          attempt: 2,
          thread_id: "019e04c9-e7fd-7a61-8aac-f6cda507528b"
        })
      )
    ).toEqual([
      "[attempt 2] Implementation",
      "        phase=implementer agent=agent-loop-implementer attempt=2 thread=019e04c9..."
    ]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "phase.completed",
          phase: "requirements",
          duration_ms: 10700
        })
      )
    ).toEqual(["[ok] Requirements completed in 10.7s"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "phase.failed",
          phase: "planner",
          duration_ms: 842,
          message: "bad plan"
        })
      )
    ).toEqual(["[failed] Planning failed in 842ms", "        bad plan"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "artifact.written",
          attributes: { artifact: "requirements.json" }
        })
      )
    ).toEqual(["  - wrote requirements.json"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "decision.made",
          attributes: { decision: "implement" }
        })
      )
    ).toEqual(["  - decision: implement"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "lane.started",
          phase: "implementer",
          message: "Lane workstream-1 started",
          attributes: { lane_id: "workstream-1" }
        })
      )
    ).toEqual(["  - Lane workstream-1 started lane=workstream-1"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "lane.plan.revision_requested",
          level: "warn",
          phase: "lane_planner",
          message: "Lane plan revision requested after verification policy rejection"
        })
      )
    ).toEqual(["[warn] Lane plan revision requested after verification policy rejection"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "integration.started",
          phase: "integrator",
          message: "Integration started"
        })
      )
    ).toEqual(["  - Integration started"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "final_gate.completed",
          phase: "reviewer",
          message: "Final review completed",
          attributes: { gate: "review" }
        })
      )
    ).toEqual(["  - final gate review: Final review completed"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "verifier.command.started",
          phase: "verifier",
          message: "Verifier command started: npm test",
          attributes: {
            command: "npm test",
            lane_id: "workstream-1"
          }
        })
      )
    ).toEqual(["  - running lane=workstream-1: npm test"]);

    expect(
      formatHumanProgressEvent(
        event({
          type: "resume.point.inferred",
          message: "Resume point inferred: lane",
          attributes: { resume_point: "lane" }
        })
      )
    ).toEqual(["  - resume point=lane: Resume point inferred: lane"]);
  });

  it("classifies human progress severity and live progress events", () => {
    expect(humanProgressSeverity(event({ type: "phase.completed", phase: "requirements" }))).toBe(
      "ok"
    );
    expect(
      humanProgressSeverity(
        event({
          type: "verifier.command.completed",
          phase: "verifier",
          attributes: { command: "npm test", exit_code: 1 }
        })
      )
    ).toBe("warn");
    expect(humanProgressSeverity(event({ type: "phase.failed", phase: "planner" }))).toBe("error");
    expect(humanProgressSeverity(event({ type: "lane.plan.invalid", phase: "lane_planner" }))).toBe(
      "error"
    );
    expect(
      humanProgressSeverity(
        event({
          type: "lane.plan.revision_requested",
          level: "warn",
          phase: "lane_planner"
        })
      )
    ).toBe("warn");
    expect(
      humanProgressSeverity(
        event({
          type: "yolo_mode.enabled",
          level: "warn"
        })
      )
    ).toBe("warn");
    expect(humanProgressSeverity(event({ type: "phase.heartbeat", phase: "implementer" }))).toBe(
      "running"
    );
    expect(isLiveProgressEvent(event({ type: "phase.heartbeat", phase: "implementer" }))).toBe(
      true
    );
    expect(
      isLiveProgressEvent(
        event({
          type: "agent.activity",
          attributes: { action: "exec_command", command: "npm test" }
        })
      )
    ).toBe(true);
    expect(isLiveProgressEvent(event({ type: "phase.failed", phase: "planner" }))).toBe(false);
  });

  it("colorizes pretty console output only when enabled", () => {
    const sample = event({
      type: "phase.completed",
      phase: "requirements",
      duration_ms: 10700
    });
    const colored: string[] = [];
    const plain: string[] = [];
    const autoNonTty: string[] = [];
    const noColor: string[] = [];

    new ConsoleEventSink({
      write: (chunk) => colored.push(chunk),
      color: true,
      live: false,
      env: {}
    }).emit(sample);
    new ConsoleEventSink({
      write: (chunk) => plain.push(chunk),
      color: false,
      live: false,
      isTty: true
    }).emit(sample);
    new ConsoleEventSink({
      write: (chunk) => autoNonTty.push(chunk),
      color: "auto",
      live: false,
      isTty: false
    }).emit(sample);
    new ConsoleEventSink({
      write: (chunk) => noColor.push(chunk),
      color: true,
      live: false,
      env: { NO_COLOR: "1" }
    }).emit(sample);

    expect(colored.join("")).toMatch(ANSI_PATTERN);
    expect(colored.join("")).toContain("[ok] Requirements completed in 10.7s");
    expect(plain.join("")).toBe("[ok] Requirements completed in 10.7s\n");
    expect(autoNonTty.join("")).toBe("[ok] Requirements completed in 10.7s\n");
    expect(noColor.join("")).toBe("[ok] Requirements completed in 10.7s\n");
  });

  it("prints YOLO mode warnings with warning color when color is enabled", () => {
    const chunks: string[] = [];
    new ConsoleEventSink({
      write: (chunk) => chunks.push(chunk),
      color: true,
      live: false,
      env: {}
    }).emit(
      event({
        type: "yolo_mode.enabled",
        level: "warn",
        message:
          "YOLO mode enabled: Codex turns will use danger-full-access with approval prompts disabled"
      })
    );

    expect(chunks.join("")).toMatch(ANSI_PATTERN);
    expect(chunks.join("")).toContain(
      "[warn] YOLO mode enabled: Codex turns will use danger-full-access with approval prompts disabled"
    );
  });

  it("renders live progress only in live mode and clears it around durable lines", async () => {
    const liveChunks: string[] = [];
    const terminalColumns = 48;
    const liveSink = new ConsoleEventSink({
      write: (chunk) => liveChunks.push(chunk),
      color: false,
      live: true,
      isTty: true,
      spinnerIntervalMs: 1000,
      terminalColumns
    });

    liveSink.emit(
      event({
        type: "phase.started",
        phase: "implementer",
        agent: "agent-loop-implementer"
      })
    );
    liveSink.emit(
      event({
        type: "phase.heartbeat",
        phase: "implementer",
        attributes: {
          elapsed_ms: 90000,
          latest_activity: "editing README.md"
        }
      })
    );
    liveSink.emit(
      event({
        type: "artifact.written",
        attributes: { artifact: "requirements.json" }
      })
    );
    liveSink.emit(
      event({
        type: "phase.completed",
        phase: "implementer",
        duration_ms: 91000
      })
    );
    await liveSink.flush();

    const liveOutput = liveChunks.join("");
    expect(liveOutput).toContain(CLEAR_LINE);
    expect(liveOutput).toContain("| [phase] Implementation");
    expect(liveOutput).toContain("| [still] Implementation running for 1m30s");
    for (const chunk of liveChunks.filter((item) => item.startsWith(CLEAR_LINE))) {
      expect(chunk.slice(CLEAR_LINE.length).length).toBeLessThanOrEqual(terminalColumns - 1);
    }
    expect(liveOutput).toContain("  - wrote requirements.json\n");
    expect(liveOutput).toContain("[ok] Implementation completed in 1m31s\n");

    const plainChunks: string[] = [];
    new ConsoleEventSink({
      write: (chunk) => plainChunks.push(chunk),
      live: false,
      isTty: true,
      color: false
    }).emit(
      event({
        type: "phase.heartbeat",
        phase: "implementer",
        attributes: {
          elapsed_ms: 90000,
          latest_activity: "editing README.md"
        }
      })
    );
    expect(plainChunks.join("")).toBe(
      "[still] Implementation running for 1m30s\n        latest=editing README.md\n"
    );
  });

  it("aggregates parallel subagent activity into a single live line", async () => {
    const chunks: string[] = [];
    const sink = new ConsoleEventSink({
      write: (chunk) => chunks.push(chunk),
      color: false,
      live: true,
      isTty: true,
      spinnerIntervalMs: 1000,
      terminalColumns: 120
    });

    sink.emit(event({ type: "phase.started", phase: "researcher" }));
    sink.emit(
      event({
        type: "subagent.started",
        phase: "researcher",
        turn_id: "turn-1",
        message: "Subagent started: explorer",
        attributes: {
          item_id: "subagent-1",
          subagent_role: "explorer"
        }
      })
    );
    sink.emit(
      event({
        type: "subagent.started",
        phase: "researcher",
        turn_id: "turn-2",
        message: "Subagent started: reviewer",
        attributes: {
          item_id: "subagent-2",
          subagent_role: "reviewer"
        }
      })
    );
    sink.emit(
      event({
        type: "subagent.completed",
        phase: "researcher",
        turn_id: "turn-1",
        message: "Subagent completed: explorer",
        attributes: {
          item_id: "subagent-1",
          subagent_role: "explorer"
        }
      })
    );
    await sink.flush();

    const output = chunks.join("");
    expect(output).toContain("  - subagent started role=explorer\n");
    expect(output).toContain("  - subagent started role=reviewer\n");
    expect(output).toContain("Research running - 2 active: explorer, reviewer");
    expect(output).toContain("Research running - 1 active: reviewer");
    expect(output).not.toContain("2 active: explorer, reviewer\n|");
  });

  it("filters low-signal activity by default and shows it in debug detail", () => {
    const reasoning = event({
      level: "debug",
      type: "agent.activity",
      phase: "requirements",
      message: "item completed reasoning",
      attributes: {
        action: "item_completed",
        item_type: "reasoning"
      }
    });

    expect(new HumanProgressFormatter().format(reasoning)).toEqual([]);
    expect(new HumanProgressFormatter({ detail: true }).format(reasoning)).toEqual([
      "  - activity item completed reasoning"
    ]);
    expect(
      new HumanProgressFormatter().format(
        event({
          type: "agent.activity",
          attributes: {
            action: "item_completed",
            command: "npm test"
          }
        })
      )
    ).toEqual(["  - item completed: npm test"]);
  });

  it("redacts and truncates secret-like text and attributes", () => {
    const token = "abc123abc123abc123abc123";
    const text = sanitizeText(`Authorization: Bearer ${token} ${"x".repeat(300)}`);
    const attributes = sanitizeAttributes({
      authorization: `Bearer ${token}`,
      command: `API_KEY=${token} npm test`,
      long: "x".repeat(300),
      ok: true
    });

    expect(text).not.toContain(token);
    expect(text.length).toBeLessThanOrEqual(240);
    expect(attributes).toMatchObject({
      authorization: "[REDACTED]",
      command: "API_KEY=[REDACTED] npm test",
      ok: true
    });
    expect(String(attributes?.long).length).toBeLessThanOrEqual(240);
  });

  it("writes structured JSONL events and applies default telemetry redaction", async () => {
    const repoPath = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-obs-")));
    const store = await ArtifactStore.create({
      runRoot: path.join(repoPath, ".agent-loop", "runs"),
      runId: "20260507-160000-observability"
    });
    const config = await loadConfig({
      repo: repoPath,
      logLevel: "silent"
    });
    const telemetry = await createRunTelemetry({ store, config, runId: "run-1" });

    await new JsonlFileEventSink(store).emit(event({ type: "phase.started" }));
    await telemetry.runStarted({
      authorization: "Bearer secret-token",
      command: "API_KEY=secret-token npm test"
    });
    await telemetry.flush();

    const lines = (await readFile(store.paths.eventsFile, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    const redacted = JSON.parse(lines[1] ?? "{}") as AgentLoopEvent;
    expect(redacted.type).toBe("run.started");
    expect(JSON.stringify(redacted)).not.toContain("secret-token");
    expect(redacted.attributes).toMatchObject({
      authorization: "[REDACTED]",
      command: "API_KEY=[REDACTED] npm test"
    });
  });

  it("keeps persisted events plain when console color and live rendering are enabled", async () => {
    const repoPath = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-obs-")));
    const store = await ArtifactStore.create({
      runRoot: path.join(repoPath, ".agent-loop", "runs"),
      runId: "20260507-160050-console-presentation"
    });
    const consoleChunks: string[] = [];
    const logger = new AgentLoopLogger([
      { sink: new JsonlFileEventSink(store), level: "trace" },
      {
        sink: new ConsoleEventSink({
          write: (chunk) => consoleChunks.push(chunk),
          color: true,
          live: true,
          isTty: true,
          env: {},
          spinnerIntervalMs: 1000
        }),
        level: "trace"
      }
    ]);

    await logger.emit(event({ type: "phase.started", phase: "implementer" }));
    await logger.emit(
      event({
        type: "phase.completed",
        phase: "implementer",
        duration_ms: 1200
      })
    );
    await logger.flush();

    const persisted = await readFile(store.paths.eventsFile, "utf8");
    expect(consoleChunks.join("")).toMatch(ANSI_PATTERN);
    expect(consoleChunks.join("")).toContain(CLEAR_LINE);
    expect(persisted).not.toMatch(ANSI_PATTERN);
    expect(persisted).not.toContain(CLEAR_LINE);
    expect(JSON.parse(persisted.trim().split("\n")[0] ?? "{}")).toMatchObject({
      type: "phase.started",
      phase: "implementer"
    });
  });

  it("emits phase heartbeats and clears the timer after completion", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-07T16:00:00.000Z"));
    try {
      const repoPath = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-obs-")));
      const store = await ArtifactStore.create({
        runRoot: path.join(repoPath, ".agent-loop", "runs"),
        runId: "20260507-160100-heartbeat"
      });
      const config = await loadConfig({
        repo: repoPath,
        logLevel: "silent"
      });
      const telemetry = await createRunTelemetry({
        store,
        config,
        runId: "run-1",
        heartbeatIntervalMs: 1000
      });

      await telemetry.phaseStarted({
        phase: "implementer",
        status: "implementing",
        agent: "agent-loop-implementer",
        attempt: 1,
        message: "editing README.md"
      });
      await vi.advanceTimersByTimeAsync(1000);
      await telemetry.phaseCompleted({
        phase: "implementer",
        status: "implemented",
        agent: "agent-loop-implementer",
        attempt: 1
      });
      await vi.advanceTimersByTimeAsync(1000);
      await telemetry.flush();

      const events = (await readFile(store.paths.eventsFile, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as AgentLoopEvent);
      const heartbeats = events.filter((item) => item.type === "phase.heartbeat");
      expect(heartbeats).toHaveLength(1);
      expect(heartbeats[0]).toMatchObject({
        phase: "implementer",
        attempt: 1,
        duration_ms: 1000,
        attributes: {
          elapsed_ms: 1000,
          latest_activity: "editing README.md"
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

class MemorySink implements AgentLoopEventSink {
  readonly events: AgentLoopEvent[] = [];
  flushed = false;

  emit(event: AgentLoopEvent): void {
    this.events.push(event);
  }

  flush(): void {
    this.flushed = true;
  }
}

function event(overrides: Partial<AgentLoopEvent> = {}): AgentLoopEvent {
  return {
    timestamp: "2026-05-07T16:00:00.000Z",
    level: "info",
    type: "run.started",
    run_id: "run-1",
    message: "sample event",
    ...overrides
  };
}

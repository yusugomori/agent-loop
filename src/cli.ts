#!/usr/bin/env node

import { Command, InvalidArgumentError } from "commander";
import { commitRun } from "./app/commitService.js";
import { renderRunDiff } from "./app/diffService.js";
import type { AgentLoopMode } from "./config.js";
import {
  type AgentLoopLogFormat,
  type AgentLoopLogLevel,
  type AgentLoopOtelProtocol,
  isLogFormat,
  isLogLevel,
  isOtelProtocol
} from "./observability/events.js";
import { formatDuration, phaseLabel } from "./observability/humanFormatter.js";
import { type CleanRunReport, cleanRun } from "./runs/cleanRun.js";
import {
  listRuns,
  type RunEventSummary,
  type RunSnapshot,
  readRunEvents,
  readRunSnapshot,
  resolveRunRef,
  resolveRunRoot
} from "./runs/RunStore.js";
import {
  type ResumeAgentLoopInput,
  type RunAgentLoopInput,
  resumeAgentLoop,
  runAgentLoop
} from "./workflow/runWorkflow.js";

type RunCommandOptions = {
  repo: string;
  requirements?: string;
  task?: string;
  mode?: AgentLoopMode;
  yolo?: boolean;
  maxIterations: number;
  maxPlanRevisions: number;
  test: string[];
  worktree: boolean;
  baseBranch?: string;
  network: boolean;
  autoCommit: boolean;
  config?: string;
  dryRun: boolean;
  logLevel?: AgentLoopLogLevel;
  logFormat?: AgentLoopLogFormat;
  quiet?: boolean;
  debugProtocol?: boolean;
  otel?: boolean;
  otelEndpoint?: string;
  otelServiceName?: string;
  otelProtocol?: AgentLoopOtelProtocol;
  otelLogs?: boolean;
  otelConsole?: boolean;
};

type StatusCommandOptions = {
  repo: string;
  config?: string;
  json: boolean;
  events: number;
};

type DiffCommandOptions = {
  repo: string;
  config?: string;
  final: boolean;
  current: boolean;
  stat: boolean;
  nameOnly: boolean;
  summary: boolean;
  lane?: number;
  integration: boolean;
};

type CommitCommandOptions = {
  repo: string;
  config?: string;
  message?: string;
  allowStopped: boolean;
  json: boolean;
};

type CleanCommandOptions = {
  repo: string;
  config?: string;
  all: boolean;
  olderThanDays?: number;
  dryRun: boolean;
  force: boolean;
  json: boolean;
};

type ResumeCommandOptions = {
  repo?: string;
  config?: string;
  mode?: AgentLoopMode;
  yolo?: boolean;
  maxIterations?: number;
  test: string[];
  network: boolean;
  autoCommit: boolean;
  dryRun: boolean;
  force: boolean;
  logLevel?: AgentLoopLogLevel;
  logFormat?: AgentLoopLogFormat;
  quiet?: boolean;
  debugProtocol?: boolean;
  otel?: boolean;
  otelEndpoint?: string;
  otelServiceName?: string;
  otelProtocol?: AgentLoopOtelProtocol;
  otelLogs?: boolean;
  otelConsole?: boolean;
};

function parsePositiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError("must be a positive integer");
  }
  return parsed;
}

function parseNonNegativeInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError("must be a non-negative integer");
  }
  return parsed;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseLogLevel(value: string): AgentLoopLogLevel {
  if (!isLogLevel(value)) {
    throw new InvalidArgumentError("must be one of silent, error, warn, info, debug, trace");
  }
  return value;
}

function parseLogFormat(value: string): AgentLoopLogFormat {
  if (!isLogFormat(value)) {
    throw new InvalidArgumentError("must be one of pretty, json");
  }
  return value;
}

function parseOtelProtocol(value: string): AgentLoopOtelProtocol {
  if (!isOtelProtocol(value)) {
    throw new InvalidArgumentError("must be one of http/protobuf, grpc");
  }
  return value;
}

function parseAgentLoopMode(value: string): AgentLoopMode {
  if (value !== "default" && value !== "yolo") {
    throw new InvalidArgumentError("must be one of default, yolo");
  }
  return value;
}

function resolveModeOption(options: {
  mode?: AgentLoopMode;
  yolo?: boolean;
}): AgentLoopMode | undefined {
  if (options.yolo === true && options.mode === "default") {
    throw new InvalidArgumentError("--yolo cannot be combined with --mode default");
  }
  return options.yolo === true ? "yolo" : options.mode;
}

function toRunInput(options: RunCommandOptions): RunAgentLoopInput {
  const hasRequirements = Boolean(options.requirements);
  const hasTask = Boolean(options.task);

  if (hasRequirements === hasTask) {
    throw new InvalidArgumentError("exactly one of --requirements or --task is required");
  }

  return {
    repo: options.repo,
    requirements: options.requirements,
    task: options.task,
    mode: resolveModeOption(options),
    maxIterations: options.maxIterations,
    maxPlanRevisions: options.maxPlanRevisions,
    tests: options.test,
    useWorktree: options.worktree,
    baseBranch: options.baseBranch,
    network: options.network,
    autoCommit: options.autoCommit,
    configPath: options.config,
    dryRun: options.dryRun,
    logLevel: options.quiet ? "silent" : options.logLevel,
    logFormat: options.logFormat,
    debugProtocol: options.debugProtocol,
    otelEnabled: options.otel === true || options.otelLogs === true ? true : undefined,
    otelEndpoint: options.otelEndpoint,
    otelServiceName: options.otelServiceName,
    otelProtocol: options.otelProtocol,
    otelLogs: options.otelLogs,
    otelConsole: options.otelConsole
  };
}

function toResumeInput(run: string, options: ResumeCommandOptions): ResumeAgentLoopInput {
  return {
    run,
    repo: options.repo,
    configPath: options.config,
    mode: resolveModeOption(options),
    maxIterations: options.maxIterations,
    tests: options.test,
    network: options.network,
    autoCommit: options.autoCommit,
    dryRun: options.dryRun,
    force: options.force,
    logLevel: options.quiet ? "silent" : options.logLevel,
    logFormat: options.logFormat,
    debugProtocol: options.debugProtocol,
    otelEnabled: options.otel === true || options.otelLogs === true ? true : undefined,
    otelEndpoint: options.otelEndpoint,
    otelServiceName: options.otelServiceName,
    otelProtocol: options.otelProtocol,
    otelLogs: options.otelLogs,
    otelConsole: options.otelConsole
  };
}

export function createProgram(): Command {
  const program = new Command();

  program.name("agent-loop").description("Local Codex agent loop orchestrator").version("0.1.0");

  program
    .command("run")
    .description("Start a new local agent loop run")
    .option("--repo <path>", "target repository", ".")
    .option("--requirements <path>", "requirements markdown file")
    .option("--task <text>", "inline task requirements")
    .option(
      "--max-iterations <n>",
      "maximum implementation/review iterations",
      parsePositiveInteger,
      3
    )
    .option("--max-plan-revisions <n>", "maximum plan gate revisions", parsePositiveInteger, 3)
    .option("--test <command>", "verification command; may be provided multiple times", collect, [])
    .option("--no-worktree", "run directly in the current working tree")
    .option("--base-branch <branch>", "base branch or ref for worktree creation")
    .option("--network", "allow network access for the implementer", false)
    .option("--auto-commit", "commit approved changes automatically", false)
    .option("--config <path>", "config file path")
    .option("--mode <mode>", "execution mode: default or yolo", parseAgentLoopMode)
    .option(
      "--yolo",
      "DANGEROUS: run Codex turns with danger-full-access and no approval prompts",
      false
    )
    .option("--dry-run", "stop after requirements, research, planning, and plan gate", false)
    .option("--log-level <level>", "minimum stderr log level", parseLogLevel)
    .option("--log-format <format>", "stderr log format: pretty or json", parseLogFormat)
    .option("--quiet", "disable stderr progress logs")
    .option("--debug-protocol", "write raw app-server protocol events to run artifacts")
    .option("--otel", "export OpenTelemetry traces")
    .option("--otel-endpoint <url>", "OTLP endpoint; HTTP endpoints append /v1/traces when needed")
    .option("--otel-service-name <name>", "OpenTelemetry service name")
    .option(
      "--otel-protocol <protocol>",
      "OTLP trace protocol: http/protobuf or grpc",
      parseOtelProtocol
    )
    .option("--otel-logs", "reserve OpenTelemetry log export in config and enable OTel traces")
    .option("--otel-console", "write OTel-style span records to stderr for debugging")
    .action(async (options: RunCommandOptions, command: Command) => {
      let input: RunAgentLoopInput;
      try {
        input = toRunInput(options);
      } catch (error) {
        if (error instanceof InvalidArgumentError) {
          command.error(error.message, { exitCode: 1, code: error.code });
        }
        throw error;
      }

      let result: Awaited<ReturnType<typeof runAgentLoop>>;
      try {
        result = await runAgentLoop(input);
      } catch (error) {
        command.error(error instanceof Error ? error.message : String(error), {
          exitCode: 1
        });
      }

      console.log(`Status: ${result.status}`);
      if (result.runDir) {
        console.log(`Run directory: ${result.runDir}`);
      }

      if (
        result.status === "stopped" ||
        result.status === "max_iterations_reached" ||
        result.status === "max_plan_revisions_reached"
      ) {
        process.exitCode = 1;
      }
    });

  program
    .command("status")
    .description("Inspect an existing agent loop run")
    .argument("[run]", "run directory or run id; defaults to latest run")
    .option("--repo <path>", "target repository", ".")
    .option("--config <path>", "config file path")
    .option("--json", "print machine-readable JSON", false)
    .option("--events <n>", "show the last N events", parseNonNegativeInteger, 0)
    .action(async (run: string | undefined, options: StatusCommandOptions, command: Command) => {
      try {
        const runDir = await resolveRunRef({
          repo: options.repo,
          configPath: options.config,
          run
        });
        const [snapshot, events] = await Promise.all([
          readRunSnapshot(runDir),
          readRunEvents(runDir, options.events)
        ]);

        if (options.json) {
          console.log(JSON.stringify({ ...snapshot, events }, null, 2));
        } else {
          console.log(formatStatus(snapshot, events));
        }
      } catch (error) {
        command.error(error instanceof Error ? error.message : String(error), {
          exitCode: 1
        });
      }
    });

  program
    .command("diff")
    .description("Show a run's final patch or current worktree diff")
    .argument("[run]", "run directory or run id; defaults to latest run")
    .option("--repo <path>", "target repository", ".")
    .option("--config <path>", "config file path")
    .option("--final", "read final.patch only", false)
    .option("--current", "read the current git diff from the recorded worktree", false)
    .option("--stat", "show diff stats", false)
    .option("--name-only", "show changed file names only", false)
    .option("--summary", "show a risk-oriented diff summary", false)
    .option("--lane <n>", "show a workstream lane patch or current lane diff", parsePositiveInteger)
    .option("--integration", "show the integration worktree diff", false)
    .action(async (run: string | undefined, options: DiffCommandOptions, command: Command) => {
      try {
        const snapshot = await readTargetRun(options.repo, options.config, run);
        writeOutput(await renderRunDiff(snapshot, options));
      } catch (error) {
        command.error(error instanceof Error ? error.message : String(error), {
          exitCode: 1
        });
      }
    });

  program
    .command("commit")
    .description("Commit an approved run's changes locally")
    .argument("[run]", "run directory or run id; defaults to latest run")
    .option("--repo <path>", "target repository", ".")
    .option("--config <path>", "config file path")
    .option("--message <text>", "commit message")
    .option("--allow-stopped", "allow committing runs that did not finish with done", false)
    .option("--json", "print machine-readable JSON", false)
    .action(async (run: string | undefined, options: CommitCommandOptions, command: Command) => {
      try {
        const snapshot = await readTargetRun(options.repo, options.config, run);
        const result = await commitRun(snapshot, options);
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`Committed ${result.sha}`);
          console.log(`Message: ${result.message}`);
          console.log(`Run directory: ${snapshot.runDir}`);
        }
      } catch (error) {
        command.error(error instanceof Error ? error.message : String(error), {
          exitCode: 1
        });
      }
    });

  program
    .command("clean")
    .description("Remove run artifacts and agent-loop-created worktrees")
    .argument("[run]", "run directory or run id")
    .option("--repo <path>", "target repository", ".")
    .option("--config <path>", "config file path")
    .option("--all", "clean all runs under the configured run root", false)
    .option("--older-than-days <n>", "clean runs older than N days", parsePositiveInteger)
    .option("--dry-run", "show what would be removed without deleting anything", false)
    .option("--force", "allow forced worktree removal", false)
    .option("--json", "print machine-readable JSON", false)
    .action(async (run: string | undefined, options: CleanCommandOptions, command: Command) => {
      try {
        const runDirs = await resolveCleanRunDirs(run, options);
        const reports = [];
        for (const runDir of runDirs) {
          reports.push(
            await cleanRun({
              runDir,
              force: options.force,
              dryRun: options.dryRun
            })
          );
        }

        if (options.json) {
          console.log(JSON.stringify({ runs: reports }, null, 2));
        } else {
          console.log(formatCleanReports(reports));
        }
      } catch (error) {
        command.error(error instanceof Error ? error.message : String(error), {
          exitCode: 1
        });
      }
    });

  program
    .command("resume")
    .description("Resume an existing agent loop run")
    .argument("<run>", "run directory or run id")
    .option("--repo <path>", "target repository")
    .option("--config <path>", "config file path")
    .option("--mode <mode>", "execution mode: default or yolo", parseAgentLoopMode)
    .option(
      "--yolo",
      "DANGEROUS: run Codex turns with danger-full-access and no approval prompts",
      false
    )
    .option(
      "--max-iterations <n>",
      "maximum implementation/review iterations",
      parsePositiveInteger
    )
    .option("--test <command>", "verification command; may be provided multiple times", collect, [])
    .option("--network", "allow network access for the implementer", false)
    .option("--auto-commit", "commit approved changes automatically", false)
    .option("--dry-run", "validate resume inputs without continuing implementation", false)
    .option("--force", "resume terminal or stopped runs", false)
    .option("--log-level <level>", "minimum stderr log level", parseLogLevel)
    .option("--log-format <format>", "stderr log format: pretty or json", parseLogFormat)
    .option("--quiet", "disable stderr progress logs")
    .option("--debug-protocol", "write raw app-server protocol events to run artifacts")
    .option("--otel", "export OpenTelemetry traces")
    .option("--otel-endpoint <url>", "OTLP endpoint; HTTP endpoints append /v1/traces when needed")
    .option("--otel-service-name <name>", "OpenTelemetry service name")
    .option(
      "--otel-protocol <protocol>",
      "OTLP trace protocol: http/protobuf or grpc",
      parseOtelProtocol
    )
    .option("--otel-logs", "reserve OpenTelemetry log export in config and enable OTel traces")
    .option("--otel-console", "write OTel-style span records to stderr for debugging")
    .action(async (run: string, options: ResumeCommandOptions, command: Command) => {
      try {
        const result = await resumeAgentLoop(toResumeInput(run, options));
        console.log(`Status: ${result.status}`);
        console.log(`Run directory: ${result.runDir}`);

        if (
          result.status === "stopped" ||
          result.status === "max_iterations_reached" ||
          result.status === "max_plan_revisions_reached"
        ) {
          process.exitCode = 1;
        }
      } catch (error) {
        command.error(error instanceof Error ? error.message : String(error), {
          exitCode: 1
        });
      }
    });

  return program;
}

async function readTargetRun(
  repo: string,
  configPath: string | undefined,
  run: string | undefined
): Promise<RunSnapshot> {
  const runDir = await resolveRunRef({
    repo,
    configPath,
    run
  });
  return readRunSnapshot(runDir);
}

async function resolveCleanRunDirs(
  run: string | undefined,
  options: CleanCommandOptions
): Promise<string[]> {
  if (!run && !options.all && options.olderThanDays === undefined) {
    throw new Error("clean requires a run target, --all, or --older-than-days");
  }
  if (run && (options.all || options.olderThanDays !== undefined)) {
    throw new Error("clean run target cannot be combined with --all or --older-than-days");
  }

  if (run) {
    return [
      await resolveRunRef({
        repo: options.repo,
        configPath: options.config,
        run
      })
    ];
  }

  const runRoot = await resolveRunRoot(options.repo, options.config);
  const runs = await listRuns(runRoot);
  const cutoff =
    options.olderThanDays === undefined
      ? null
      : Date.now() - options.olderThanDays * 24 * 60 * 60 * 1000;

  return runs
    .filter((entry) => cutoff === null || entry.mtimeMs < cutoff)
    .map((entry) => entry.runDir);
}

function writeOutput(output: string): void {
  process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
}

function formatCleanReports(reports: CleanRunReport[]): string {
  if (reports.length === 0) {
    return "No runs matched.";
  }

  const lines: string[] = [];
  for (const report of reports) {
    lines.push(`Run: ${report.runId}`);
    lines.push(`Dry run: ${yesNo(report.dryRun)}`);
    appendPathList(lines, "Planned", report.planned);
    appendPathList(lines, "Removed", report.removed);
    if (report.skipped.length > 0) {
      lines.push("Skipped:");
      for (const skipped of report.skipped) {
        lines.push(`  ${skipped.path || "(none)"} - ${skipped.reason}`);
      }
    }
  }

  return lines.join("\n");
}

function appendPathList(lines: string[], title: string, paths: string[]): void {
  if (paths.length === 0) {
    return;
  }

  lines.push(`${title}:`);
  for (const filePath of paths) {
    lines.push(`  ${filePath}`);
  }
}

function formatStatus(snapshot: RunSnapshot, events: RunEventSummary[]): string {
  const state = snapshot.state;
  const availability = snapshot.artifactAvailability;
  const lines = [
    `Run: ${snapshot.runId}`,
    `Status: ${state?.status ?? "unknown"}`,
    `Current phase: ${state?.current_phase ?? "none"}`,
    `Current agent: ${state?.current_agent ?? "none"}`,
    `Current activity: ${state?.current_activity ?? "none"}`,
    `Workflow mode: ${state?.workflow_mode ?? "sequential"}`,
    `Agent mode: ${state?.agent_loop_mode ?? "default"}`,
    `Attempts: ${state?.attempt ?? 0}`,
    `Plan attempts: ${state?.plan_attempt ?? 0}`,
    `Repo root: ${state?.repo_root ?? "unknown"}`,
    `Worktree: ${state?.worktree_path ?? "unknown"}`,
    ...(state?.workflow_mode === "workstream"
      ? [
          `Lane count: ${state.lane_count ?? state.lanes?.length ?? 0}`,
          `Integration: ${state.integration?.status ?? "not_started"}`,
          `Integration worktree: ${
            state.final_worktree_path ?? state.integration?.worktree_path ?? "unknown"
          }`
        ]
      : []),
    "Artifacts:",
    `  requirements: ${yesNo(availability.requirements)}`,
    `  research: ${yesNo(availability.research)}`,
    `  plan: ${yesNo(availability.plan)}`,
    `  plan markdown: ${yesNo(availability.planMarkdown)}`,
    `  plan reviews: ${availability.planReviews}`,
    `  execution policies: ${availability.executionPolicies}`,
    `  implementations: ${availability.implementations}`,
    `  verifications: ${availability.verifications}`,
    `  reviews: ${availability.reviews}`,
    `  lane plan: ${yesNo(availability.lanePlan)}`,
    `  lane evaluation: ${yesNo(availability.laneEvaluation)}`,
    `  lane artifacts: ${availability.laneArtifacts}`,
    `  integration report: ${yesNo(availability.integration)}`,
    `  final verification: ${yesNo(availability.finalVerification)}`,
    `  final review: ${yesNo(availability.finalReview)}`,
    `Final patch: ${snapshot.finalPatchPath} (${snapshot.finalPatchExists ? "present" : "missing"})`,
    `Summary: ${snapshot.summaryPath} (${snapshot.summaryExists ? "present" : "missing"})`,
    `Commit: ${state?.commit_sha ?? "none"}`,
    `Last event: ${state?.last_event_at ?? "none"}`
  ];

  if (state?.workflow_mode === "workstream" && state.lanes && state.lanes.length > 0) {
    lines.push("Lanes:");
    for (const lane of state.lanes) {
      lines.push(
        `  ${lane.lane_id}: ${lane.status} attempts=${lane.attempts} worktree=${
          lane.worktree_path ?? "unknown"
        }`
      );
    }
  }

  if (events.length > 0) {
    lines.push("Events:");
    for (const event of events) {
      lines.push(`  ${event.index}: ${summarizeEvent(event.event)}`);
    }
  }

  return lines.join("\n");
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

function summarizeEvent(event: unknown): string {
  if (typeof event !== "object" || event === null) {
    return String(event);
  }

  const record = event as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : undefined;
  const attributes = eventAttributesRecord(record);
  const phase = typeof record.phase === "string" ? record.phase : undefined;

  if (type === "run.completed") {
    const status = primitiveValue(attributes, "status") ?? primitiveValue(record, "status");
    return ["run completed", status ? `status=${quoteForSummary(status)}` : null]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  if (type === "run.failed") {
    return ["run failed", messageSummary(record)]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  if (type === "phase.started") {
    return [
      `phase ${phaseLabel(phase)} started`,
      primitiveSummary(record, "agent", "agent"),
      primitiveSummary(record, "attempt", "attempt"),
      primitiveSummary(record, "plan_attempt", "plan_attempt"),
      primitiveSummary(record, "thread_id", "thread")
    ]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  if (type === "phase.completed") {
    return [
      `phase ${phaseLabel(phase)} completed`,
      durationSummary(record),
      primitiveSummary(record, "agent", "agent")
    ]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  if (type === "phase.failed") {
    return [`phase ${phaseLabel(phase)} failed`, durationSummary(record), messageSummary(record)]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  if (type === "phase.heartbeat") {
    return [
      `still in ${phaseLabel(phase)}`,
      durationSummary(attributes, "elapsed_ms", "elapsed"),
      primitiveSummary(attributes, "latest_activity", "latest")
    ]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  if (type === "verifier.command.started") {
    return ["running", primitiveValue(attributes, "command") ?? primitiveValue(record, "message")]
      .filter((value): value is string => Boolean(value))
      .map((value, index) => (index === 0 ? value : quoteForSummary(value)))
      .join(" ");
  }

  if (type === "verifier.command.completed") {
    const command = primitiveValue(attributes, "command") ?? primitiveValue(record, "message");
    const exitCode = primitiveValue(attributes, "exit_code");
    const timedOut = attributes.timed_out === true;
    const result = timedOut ? "timed out" : exitCode === "0" ? "passed" : "failed";
    return [
      result,
      command ? quoteForSummary(command) : null,
      durationSummary(record),
      exitCode !== undefined && exitCode !== "0" ? `exit=${exitCode}` : null
    ]
      .filter((value): value is string => Boolean(value))
      .join(" ");
  }

  const fields = [
    "type",
    "status",
    "level",
    "phase",
    "agent",
    "attempt",
    "plan_attempt",
    "thread_id",
    "turn_id",
    "duration_ms",
    "method",
    "turnId"
  ].flatMap((field) => formatSummaryField(record, field));

  const rawAttributes = record.attributes;
  if (
    typeof rawAttributes === "object" &&
    rawAttributes !== null &&
    !Array.isArray(rawAttributes)
  ) {
    const attrRecord = rawAttributes as Record<string, unknown>;
    for (const key of [
      "decision",
      "artifact",
      "action",
      "item_type",
      "tool",
      "path",
      "command",
      "exit_code",
      "timed_out",
      "lane_id",
      "subagent_role",
      "integration_attempt",
      "resume_point",
      "reason"
    ]) {
      fields.push(...formatSummaryField(attrRecord, key));
    }
  }

  if (typeof record.message === "string" && record.message.length > 0) {
    fields.push(`message=${quoteForSummary(record.message)}`);
  }

  return fields.length > 0 ? fields.join(" ") : JSON.stringify(event);
}

function formatSummaryField(record: Record<string, unknown>, field: string): string[] {
  const value = record[field];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [`${field}=${quoteForSummary(value)}`];
  }
  return [];
}

function eventAttributesRecord(record: Record<string, unknown>): Record<string, unknown> {
  return typeof record.attributes === "object" &&
    record.attributes !== null &&
    !Array.isArray(record.attributes)
    ? (record.attributes as Record<string, unknown>)
    : {};
}

function primitiveSummary(
  record: Record<string, unknown>,
  field: string,
  label = field
): string | undefined {
  const value = primitiveValue(record, field);
  return value === undefined ? undefined : `${label}=${quoteForSummary(value)}`;
}

function primitiveValue(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function durationSummary(
  record: Record<string, unknown>,
  field = "duration_ms",
  label = "duration"
): string | undefined {
  const value = record[field];
  return typeof value === "number" ? `${label}=${formatDuration(value)}` : undefined;
}

function messageSummary(record: Record<string, unknown>): string | undefined {
  return typeof record.message === "string" && record.message.length > 0
    ? `message=${quoteForSummary(record.message)}`
    : undefined;
}

function quoteForSummary(value: string | number | boolean): string {
  const text = String(value);
  const truncated = text.length > 160 ? `${text.slice(0, 157)}...` : text;
  return /\s/.test(truncated) ? JSON.stringify(truncated) : truncated;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await createProgram().parseAsync(process.argv);
}

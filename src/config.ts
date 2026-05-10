import type { Stats } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  type AgentLoopLogFormat,
  type AgentLoopLogLevel,
  type AgentLoopOtelProtocol,
  isLogFormat,
  isLogLevel,
  isOtelProtocol
} from "./observability/events.js";
import {
  BUILTIN_SKILL_NAMES,
  DEFAULT_PHASE_SKILLS,
  type PhaseSkillName,
  WORKFLOW_PHASES,
  type WorkflowPhase
} from "./skills/PhaseSkillRegistry.js";

export type AgentLoopMode = "default" | "yolo";
export type SandboxAccess = "readOnly" | "workspaceWrite" | "externalSandbox";

export type AgentLoopConfig = {
  repoPath: string;
  model: string | null;
  mode: AgentLoopMode;
  use_worktree: boolean;
  max_iterations: number;
  max_plan_revisions: number;
  auto_commit: boolean;
  sandbox: Record<WorkflowPhase, SandboxAccess> & {
    network: boolean;
  };
  skills: Record<WorkflowPhase, PhaseSkillName>;
  tests: {
    default_commands: string[];
  };
  parallelism: {
    global_max_active_agents: number;
    fail_on_cap_exceeded: boolean;
  };
  research: {
    subagent_count: number;
    max_subagent_count: number;
  };
  review: {
    subagent_count: number;
    max_subagent_count: number;
    target: "uncommittedChanges";
    delivery: "detached";
  };
  implementation: {
    lane_count: number;
    max_lane_count: number;
    max_lane_attempts: number;
    max_allowed_touch_points_per_lane: number;
  };
  integration: {
    max_fix_attempts: number;
  };
  limits: {
    max_diff_lines: number;
    stop_on_new_dependency: boolean;
    stop_on_lockfile_change: boolean;
    stop_on_migration: boolean;
    stop_on_auth_or_payment_change: boolean;
    stop_on_large_diff: boolean;
    stop_on_forbidden_path: boolean;
    forbidden_paths: string[];
  };
  paths: {
    run_root: string;
    worktree_root: string;
  };
  app_server: {
    fake_script: string | null;
    request_timeout_ms: number;
    turn_timeout_ms: number;
  };
  logging: {
    level: AgentLoopLogLevel;
    format: AgentLoopLogFormat;
    debug_protocol: boolean;
    redact: boolean;
  };
  otel: {
    enabled: boolean;
    service_name: string;
    endpoint: string | null;
    protocol: AgentLoopOtelProtocol;
    logs: boolean;
    console: boolean;
  };
};

export type AgentLoopConfigDefaults = Omit<AgentLoopConfig, "repoPath">;

export type CliConfigOverrides = {
  repo?: string;
  configPath?: string;
  mode?: AgentLoopMode;
  maxIterations?: number;
  maxPlanRevisions?: number;
  implementationLaneCount?: number;
  tests?: string[];
  useWorktree?: boolean;
  network?: boolean;
  autoCommit?: boolean;
  logLevel?: AgentLoopLogLevel;
  logFormat?: AgentLoopLogFormat;
  debugProtocol?: boolean;
  otelEnabled?: boolean;
  otelEndpoint?: string;
  otelServiceName?: string;
  otelProtocol?: AgentLoopOtelProtocol;
  otelLogs?: boolean;
  otelConsole?: boolean;
};

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? U[]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

type RawConfig = DeepPartial<AgentLoopConfigDefaults>;

const DEFAULT_APP_SERVER_REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_CODEX_TURN_TIMEOUT_MS = 600_000;
const DEFAULT_FORBIDDEN_PATHS = [".env", ".env.", ".npmrc", ".pypirc", ".agent-loop/", ".ssh/"];

export const DEFAULT_CONFIG: AgentLoopConfigDefaults = {
  model: null,
  mode: "default",
  use_worktree: true,
  max_iterations: 3,
  max_plan_revisions: 3,
  auto_commit: false,
  sandbox: {
    requirements: "externalSandbox",
    researcher: "externalSandbox",
    planner: "externalSandbox",
    plan_reviewer: "externalSandbox",
    lane_planner: "externalSandbox",
    implementer: "externalSandbox",
    verifier: "externalSandbox",
    integrator: "externalSandbox",
    reviewer: "externalSandbox",
    summarizer: "externalSandbox",
    network: false
  },
  skills: DEFAULT_PHASE_SKILLS,
  tests: {
    default_commands: []
  },
  parallelism: {
    global_max_active_agents: 6,
    fail_on_cap_exceeded: true
  },
  research: {
    subagent_count: 3,
    max_subagent_count: 4
  },
  review: {
    subagent_count: 2,
    max_subagent_count: 3,
    target: "uncommittedChanges",
    delivery: "detached"
  },
  implementation: {
    lane_count: 2,
    max_lane_count: 3,
    max_lane_attempts: 2,
    max_allowed_touch_points_per_lane: 5
  },
  integration: {
    max_fix_attempts: 1
  },
  limits: {
    max_diff_lines: 800,
    stop_on_new_dependency: true,
    stop_on_lockfile_change: true,
    stop_on_migration: true,
    stop_on_auth_or_payment_change: true,
    stop_on_large_diff: true,
    stop_on_forbidden_path: true,
    forbidden_paths: [...DEFAULT_FORBIDDEN_PATHS]
  },
  paths: {
    run_root: ".agent-loop/runs",
    worktree_root: ".agent-loop/worktrees"
  },
  app_server: {
    fake_script: null,
    request_timeout_ms: DEFAULT_APP_SERVER_REQUEST_TIMEOUT_MS,
    turn_timeout_ms: DEFAULT_CODEX_TURN_TIMEOUT_MS
  },
  logging: {
    level: "info",
    format: "pretty",
    debug_protocol: false,
    redact: true
  },
  otel: {
    enabled: false,
    service_name: "agent-loop",
    endpoint: null,
    protocol: "http/protobuf",
    logs: false,
    console: false
  }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeConfig<T extends Record<string, unknown>>(base: T, override: DeepPartial<T>): T {
  const merged: Record<string, unknown> = { ...base };

  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) {
      continue;
    }

    const current = merged[key];
    if (isRecord(current) && isRecord(value)) {
      merged[key] = mergeConfig(current, value);
    } else {
      merged[key] = value;
    }
  }

  return merged as T;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readConfigFile(configPath: string, explicit: boolean): Promise<RawConfig> {
  if (!(await fileExists(configPath))) {
    if (explicit) {
      throw new Error(`Config file not found: ${configPath}`);
    }
    return {};
  }

  const content = await readFile(configPath, "utf8");
  const parsed = parseYaml(content) as unknown;
  if (parsed === null || parsed === undefined) {
    return {};
  }
  if (!isRecord(parsed)) {
    throw new Error(`Config file must contain a YAML mapping: ${configPath}`);
  }

  return parsed as RawConfig;
}

function cliOverridesToConfig(input: CliConfigOverrides): RawConfig {
  const override: RawConfig = {};

  if (input.mode !== undefined) {
    override.mode = input.mode;
  }
  if (input.maxIterations !== undefined) {
    override.max_iterations = input.maxIterations;
  }
  if (input.maxPlanRevisions !== undefined) {
    override.max_plan_revisions = input.maxPlanRevisions;
  }
  if (input.implementationLaneCount !== undefined) {
    override.implementation = { lane_count: input.implementationLaneCount };
  }
  if (input.tests !== undefined && input.tests.length > 0) {
    override.tests = { default_commands: input.tests };
  }
  if (input.useWorktree !== undefined) {
    override.use_worktree = input.useWorktree;
  }
  if (input.network !== undefined) {
    override.sandbox = { network: input.network };
  }
  if (input.autoCommit !== undefined) {
    override.auto_commit = input.autoCommit;
  }
  if (
    input.logLevel !== undefined ||
    input.logFormat !== undefined ||
    input.debugProtocol !== undefined
  ) {
    override.logging = {
      ...(input.logLevel !== undefined ? { level: input.logLevel } : {}),
      ...(input.logFormat !== undefined ? { format: input.logFormat } : {}),
      ...(input.debugProtocol !== undefined ? { debug_protocol: input.debugProtocol } : {})
    };
  }
  if (
    input.otelEnabled !== undefined ||
    input.otelEndpoint !== undefined ||
    input.otelServiceName !== undefined ||
    input.otelProtocol !== undefined ||
    input.otelLogs !== undefined ||
    input.otelConsole !== undefined
  ) {
    override.otel = {
      ...(input.otelEnabled !== undefined ? { enabled: input.otelEnabled } : {}),
      ...(input.otelEndpoint !== undefined ? { endpoint: input.otelEndpoint } : {}),
      ...(input.otelServiceName !== undefined ? { service_name: input.otelServiceName } : {}),
      ...(input.otelProtocol !== undefined ? { protocol: input.otelProtocol } : {}),
      ...(input.otelLogs !== undefined ? { logs: input.otelLogs } : {}),
      ...(input.otelConsole !== undefined ? { console: input.otelConsole } : {})
    };
  }

  return override;
}

function envOverridesToConfig(
  input: CliConfigOverrides,
  current: AgentLoopConfigDefaults
): RawConfig {
  const otelEnabledFromEnv =
    parseBooleanEnv(process.env.AGENT_LOOP_OTEL) ??
    (parseBooleanEnv(process.env.OTEL_SDK_DISABLED) === true ? false : undefined);
  const otelWillBeEnabled =
    input.otelEnabled === true || current.otel.enabled || otelEnabledFromEnv === true;
  const override: RawConfig = {};
  const otel: RawConfig["otel"] = {};

  if (otelEnabledFromEnv !== undefined) {
    otel.enabled = otelEnabledFromEnv;
  }
  if (otelWillBeEnabled) {
    const endpoint =
      process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    const protocol =
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL ?? process.env.OTEL_EXPORTER_OTLP_PROTOCOL;

    if (process.env.OTEL_SERVICE_NAME) {
      otel.service_name = process.env.OTEL_SERVICE_NAME;
    }
    if (endpoint) {
      otel.endpoint = endpoint;
    }
    if (protocol && isOtelProtocol(protocol)) {
      otel.protocol = protocol;
    }
  }

  if (Object.keys(otel).length > 0) {
    override.otel = otel;
  }
  return override;
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return undefined;
}

function resolveRepoPath(repo: string | undefined): string {
  return path.resolve(process.cwd(), repo ?? ".");
}

async function assertDirectory(directoryPath: string, label: string): Promise<void> {
  let stats: Stats;
  try {
    stats = await stat(directoryPath);
  } catch (error) {
    if (isNotFound(error)) {
      throw new Error(`${label} not found: ${directoryPath}`);
    }
    throw error;
  }
  if (!stats.isDirectory()) {
    throw new Error(`${label} is not a directory: ${directoryPath}`);
  }
}

function resolveInsideRepo(repoPath: string, value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(repoPath, value);
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
}

function assertAtMost(value: number, max: number, name: string): void {
  if (value > max) {
    throw new Error(`${name} must be less than or equal to ${max}`);
  }
}

function assertBoolean(value: boolean, name: string): void {
  if (typeof value !== "boolean") {
    throw new Error(`${name} must be a boolean`);
  }
}

function assertStringArray(value: string[], name: string): void {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array of strings`);
  }
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) {
      throw new Error(`${name} must contain non-empty strings`);
    }
  }
}

function validateConfig(config: AgentLoopConfig): void {
  if (config.mode !== "default" && config.mode !== "yolo") {
    throw new Error(`Unsupported mode: ${config.mode}`);
  }

  assertPositiveInteger(config.max_iterations, "max_iterations");
  assertPositiveInteger(config.max_plan_revisions, "max_plan_revisions");
  assertPositiveInteger(
    config.parallelism.global_max_active_agents,
    "parallelism.global_max_active_agents"
  );
  assertBoolean(config.parallelism.fail_on_cap_exceeded, "parallelism.fail_on_cap_exceeded");
  assertNonNegativeInteger(config.research.subagent_count, "research.subagent_count");
  assertNonNegativeInteger(config.research.max_subagent_count, "research.max_subagent_count");
  assertAtMost(config.research.max_subagent_count, 4, "research.max_subagent_count");
  if (config.research.subagent_count > config.research.max_subagent_count) {
    throw new Error(
      "research.subagent_count must be less than or equal to research.max_subagent_count"
    );
  }
  assertNonNegativeInteger(config.review.subagent_count, "review.subagent_count");
  assertNonNegativeInteger(config.review.max_subagent_count, "review.max_subagent_count");
  assertAtMost(config.review.max_subagent_count, 3, "review.max_subagent_count");
  if (config.review.subagent_count > config.review.max_subagent_count) {
    throw new Error(
      "review.subagent_count must be less than or equal to review.max_subagent_count"
    );
  }
  if (config.review.target !== "uncommittedChanges") {
    throw new Error(`Unsupported review target: ${config.review.target}`);
  }
  if (config.review.delivery !== "detached") {
    throw new Error(`Unsupported review delivery: ${config.review.delivery}`);
  }
  assertPositiveInteger(config.implementation.lane_count, "implementation.lane_count");
  assertPositiveInteger(config.implementation.max_lane_count, "implementation.max_lane_count");
  assertAtMost(config.implementation.max_lane_count, 3, "implementation.max_lane_count");
  if (config.implementation.lane_count > config.implementation.max_lane_count) {
    throw new Error(
      "implementation.lane_count must be less than or equal to implementation.max_lane_count"
    );
  }
  assertPositiveInteger(
    config.implementation.max_lane_attempts,
    "implementation.max_lane_attempts"
  );
  assertPositiveInteger(
    config.implementation.max_allowed_touch_points_per_lane,
    "implementation.max_allowed_touch_points_per_lane"
  );
  assertPositiveInteger(config.integration.max_fix_attempts, "integration.max_fix_attempts");
  assertPositiveInteger(config.limits.max_diff_lines, "limits.max_diff_lines");
  assertBoolean(config.limits.stop_on_new_dependency, "limits.stop_on_new_dependency");
  assertBoolean(config.limits.stop_on_lockfile_change, "limits.stop_on_lockfile_change");
  assertBoolean(config.limits.stop_on_migration, "limits.stop_on_migration");
  assertBoolean(
    config.limits.stop_on_auth_or_payment_change,
    "limits.stop_on_auth_or_payment_change"
  );
  assertBoolean(config.limits.stop_on_large_diff, "limits.stop_on_large_diff");
  assertBoolean(config.limits.stop_on_forbidden_path, "limits.stop_on_forbidden_path");
  assertStringArray(config.limits.forbidden_paths, "limits.forbidden_paths");
  assertPositiveInteger(config.app_server.request_timeout_ms, "app_server.request_timeout_ms");
  assertPositiveInteger(config.app_server.turn_timeout_ms, "app_server.turn_timeout_ms");
  assertBoolean(config.auto_commit, "auto_commit");
  assertBoolean(config.use_worktree, "use_worktree");
  assertBoolean(config.sandbox.network, "sandbox.network");
  assertBoolean(config.logging.debug_protocol, "logging.debug_protocol");
  assertBoolean(config.logging.redact, "logging.redact");
  assertBoolean(config.otel.enabled, "otel.enabled");
  assertBoolean(config.otel.logs, "otel.logs");
  assertBoolean(config.otel.console, "otel.console");
  if (!isLogLevel(config.logging.level)) {
    throw new Error(`Unsupported logging level: ${config.logging.level}`);
  }
  if (!isLogFormat(config.logging.format)) {
    throw new Error(`Unsupported logging format: ${config.logging.format}`);
  }
  if (!isOtelProtocol(config.otel.protocol)) {
    throw new Error(`Unsupported OTel protocol: ${config.otel.protocol}`);
  }
  if (typeof config.otel.service_name !== "string" || config.otel.service_name.length === 0) {
    throw new Error("otel.service_name must be a non-empty string");
  }
  if (config.otel.endpoint !== null && typeof config.otel.endpoint !== "string") {
    throw new Error("otel.endpoint must be a string or null");
  }

  const supportedSkills = new Set<string>(BUILTIN_SKILL_NAMES);
  for (const phase of WORKFLOW_PHASES) {
    const skillName = config.skills[phase];
    if (!supportedSkills.has(skillName)) {
      throw new Error(`Unsupported skill for phase ${phase}: ${skillName}`);
    }

    const sandbox = config.sandbox[phase];
    if (sandbox !== "readOnly" && sandbox !== "workspaceWrite" && sandbox !== "externalSandbox") {
      throw new Error(`Unsupported sandbox for phase ${phase}: ${sandbox}`);
    }
  }

  for (const command of config.tests.default_commands) {
    if (typeof command !== "string" || command.length === 0) {
      throw new Error("tests.default_commands must contain non-empty strings");
    }
  }
}

export async function loadConfig(input: CliConfigOverrides = {}): Promise<AgentLoopConfig> {
  const repoPath = resolveRepoPath(input.repo);
  await assertDirectory(repoPath, "Repository");
  const configPath = input.configPath
    ? path.resolve(process.cwd(), input.configPath)
    : path.join(repoPath, ".agent-loop", "config.yml");

  const fileConfig = await readConfigFile(configPath, Boolean(input.configPath));
  const mergedFile = mergeConfig(DEFAULT_CONFIG, fileConfig);
  const mergedEnv = mergeConfig(mergedFile, envOverridesToConfig(input, mergedFile));
  const mergedCli = mergeConfig(mergedEnv, cliOverridesToConfig(input));

  const config: AgentLoopConfig = {
    ...mergedCli,
    repoPath,
    paths: {
      run_root: resolveInsideRepo(repoPath, mergedCli.paths.run_root),
      worktree_root: resolveInsideRepo(repoPath, mergedCli.paths.worktree_root)
    },
    app_server: {
      fake_script: mergedCli.app_server.fake_script
        ? resolveInsideRepo(repoPath, mergedCli.app_server.fake_script)
        : null,
      request_timeout_ms: mergedCli.app_server.request_timeout_ms,
      turn_timeout_ms: mergedCli.app_server.turn_timeout_ms
    }
  };

  validateConfig(config);
  return config;
}

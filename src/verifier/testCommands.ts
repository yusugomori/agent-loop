import { access, readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentLoopConfig } from "../config.js";
import type { ImplementationPlan, RequirementSpec, ResearchBrief } from "../schemas/index.js";
import { evaluateVerifierCommandPolicy } from "./commandPolicy.js";

export type VerifierCommandSource =
  | "builtin"
  | "cli"
  | "lane"
  | "plan"
  | "requirements"
  | "research"
  | "config"
  | "inferred";

export type VerifierCommandSelection = {
  command: string;
  source: VerifierCommandSource;
  reason: string;
};

export type VerifierCommandPolicyAction = "accepted" | "normalized" | "rejected";

export type VerifierCommandPolicyMetadata = {
  original_command: string;
  policy_action: VerifierCommandPolicyAction;
  policy_reason: string;
  blocking: boolean;
};

export type VerifierCommandPolicySelection = VerifierCommandSelection &
  VerifierCommandPolicyMetadata;

export type VerifierCommandInput = {
  cwd?: string;
  cliCommands?: string[];
  laneCommands?: string[];
  plan?: ImplementationPlan;
  requirements?: RequirementSpec;
  research?: ResearchBrief;
  config?: Pick<AgentLoopConfig, "tests">;
};

export type VerifierCommandPolicyInput = VerifierCommandInput & {
  cwd: string;
};

const BUILTIN_DIFF_CHECK: VerifierCommandSelection = {
  command: "git diff --check",
  source: "builtin",
  reason: "always run git diff --check"
};

// Legacy sync helper for callers that only need the raw command list.
// Policy-aware verifier execution must use chooseVerifierCommandPlan.
export function chooseVerifierCommands(input: VerifierCommandInput): string[] {
  return chooseExplicitVerifierCommandPlan(input).map((selection) => selection.command);
}

export async function chooseVerifierCommandPlan(
  input: VerifierCommandPolicyInput
): Promise<VerifierCommandPolicySelection[]> {
  const explicit = explicitVerifierCommands(input);
  const selected =
    explicit.length > 0
      ? uniqueSelections([BUILTIN_DIFF_CHECK, ...explicit])
      : uniqueSelections([BUILTIN_DIFF_CHECK, ...(await inferVerifierCommands(input.cwd))]);

  return applyVerifierCommandPolicy(input.cwd, selected);
}

async function applyVerifierCommandPolicy(
  cwd: string,
  selections: VerifierCommandSelection[]
): Promise<VerifierCommandPolicySelection[]> {
  const policySelections: VerifierCommandPolicySelection[] = [];

  for (const selection of selections) {
    const decision = await evaluateVerifierCommandPolicy({
      cwd,
      source: selection.source,
      command: selection.command
    });
    policySelections.push({
      command: decision.command ?? selection.command,
      source: selection.source,
      reason: `${selection.reason}; ${decision.reason}`,
      original_command: selection.command,
      policy_action: decision.action,
      policy_reason: decision.reason,
      blocking: decision.blocking
    });
  }

  return policySelections;
}

function chooseExplicitVerifierCommandPlan(
  input: VerifierCommandInput
): VerifierCommandSelection[] {
  return uniqueSelections([BUILTIN_DIFF_CHECK, ...explicitVerifierCommands(input)]);
}

function explicitVerifierCommands(input: VerifierCommandInput): VerifierCommandSelection[] {
  return (
    commandsFromSource(input.cliCommands, "cli", "CLI --test command") ??
    commandsFromSource(input.laneCommands, "lane", "lane verification hint command") ??
    commandsFromSource(
      input.plan?.phases.flatMap((phase) => phase.automated_verification),
      "plan",
      "plan automated_verification command"
    ) ??
    commandsFromSource(
      input.requirements?.test_commands,
      "requirements",
      "requirements test command"
    ) ??
    commandsFromSource(input.research?.test_commands, "research", "research test command") ??
    commandsFromSource(
      input.config?.tests.default_commands,
      "config",
      "config default test command"
    ) ??
    []
  );
}

function commandsFromSource(
  values: string[] | undefined,
  source: VerifierCommandSource,
  reason: string
): VerifierCommandSelection[] | undefined {
  const cleaned = values?.map((value) => value.trim()).filter(Boolean) ?? [];
  if (cleaned.length === 0) {
    return undefined;
  }
  return cleaned.map((command) => ({
    command,
    source,
    reason
  }));
}

async function inferVerifierCommands(cwd: string): Promise<VerifierCommandSelection[]> {
  const inferred = [
    ...(await inferPackageCommands(cwd)),
    ...(await inferCargoCommands(cwd)),
    ...(await inferGoCommands(cwd))
  ];
  return uniqueSelections(inferred);
}

async function inferPackageCommands(cwd: string): Promise<VerifierCommandSelection[]> {
  const packageJsonPath = path.join(cwd, "package.json");
  const packageJson = await readJsonFile(packageJsonPath);
  if (!packageJson || typeof packageJson !== "object" || Array.isArray(packageJson)) {
    return [];
  }

  const scripts = (packageJson as { scripts?: unknown }).scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) {
    return [];
  }

  const manager = await inferPackageManager(cwd);
  return ["test", "typecheck", "lint"].flatMap((scriptName) => {
    const script = (scripts as Record<string, unknown>)[scriptName];
    if (typeof script !== "string" || script.trim().length === 0) {
      return [];
    }
    return [
      {
        command: packageScriptCommand(manager, scriptName),
        source: "inferred" as const,
        reason: `package.json has ${scriptName} script and ${manager} is the inferred package manager`
      }
    ];
  });
}

async function inferPackageManager(cwd: string): Promise<"pnpm" | "yarn" | "npm"> {
  if (await fileExists(path.join(cwd, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (await fileExists(path.join(cwd, "yarn.lock"))) {
    return "yarn";
  }
  return "npm";
}

function packageScriptCommand(manager: "pnpm" | "yarn" | "npm", scriptName: string): string {
  if (scriptName === "test") {
    return `${manager} test`;
  }
  if (manager === "yarn") {
    return `yarn ${scriptName}`;
  }
  return `${manager} run ${scriptName}`;
}

async function inferCargoCommands(cwd: string): Promise<VerifierCommandSelection[]> {
  if (!(await fileExists(path.join(cwd, "Cargo.toml")))) {
    return [];
  }
  return [
    {
      command: "cargo test",
      source: "inferred",
      reason: "Cargo.toml exists"
    }
  ];
}

async function inferGoCommands(cwd: string): Promise<VerifierCommandSelection[]> {
  if (!(await fileExists(path.join(cwd, "go.mod")))) {
    return [];
  }
  return [
    {
      command: "go test ./...",
      source: "inferred",
      reason: "go.mod exists"
    }
  ];
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function uniqueSelections(values: VerifierCommandSelection[]): VerifierCommandSelection[] {
  const seen = new Set<string>();
  const unique: VerifierCommandSelection[] = [];

  for (const value of values) {
    if (!seen.has(value.command)) {
      seen.add(value.command);
      unique.push(value);
    }
  }

  return unique;
}

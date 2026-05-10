import type { AgentLoopConfig } from "../config.js";
import { gitWithSafeDirectory } from "../git/commands.js";
import { getDiffRiskFindings, getDiffStat } from "../git/diff.js";
import { byteLength } from "../observability/redaction.js";
import type { RunTelemetry } from "../observability/runtime.js";
import type {
  ImplementationPlan,
  RequirementSpec,
  ResearchBrief,
  VerificationReport
} from "../schemas/index.js";
import { runCommand } from "../utils/exec.js";
import { evaluateManualVerification } from "./manualVerification.js";
import { applyRiskPolicy } from "./riskPolicy.js";
import { chooseVerifierCommandPlan } from "./testCommands.js";

export { chooseVerifierCommands } from "./testCommands.js";

export type VerifierInput = {
  cwd: string;
  cliCommands?: string[];
  laneCommands?: string[];
  plan?: ImplementationPlan;
  requirements?: RequirementSpec;
  research?: ResearchBrief;
  config?: Pick<AgentLoopConfig, "tests" | "limits">;
  timeoutMs?: number;
  telemetry?: RunTelemetry;
  attempt?: number;
  laneId?: string;
};

export async function runVerifier(input: VerifierInput): Promise<VerificationReport> {
  const commandSelections = await chooseVerifierCommandPlan(input);
  const commandResults: VerificationReport["commands"] = [];

  for (const selection of commandSelections) {
    if (selection.policy_action === "rejected") {
      commandResults.push({
        command: selection.original_command,
        exit_code: 126,
        stdout: "",
        stderr: `Rejected by verifier command policy: ${selection.policy_reason}`
      });
      continue;
    }

    const command = selection.command;
    const executableCommand =
      command === "git diff --check" ? gitWithSafeDirectory("diff --check", input.cwd) : command;
    await input.telemetry?.verifierCommandStarted({
      command,
      attempt: input.attempt,
      laneId: input.laneId
    });
    const result = await runCommand({
      command: executableCommand,
      cwd: input.cwd,
      timeoutMs: input.timeoutMs
    });
    await input.telemetry?.verifierCommandCompleted({
      command,
      attempt: input.attempt,
      laneId: input.laneId,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      stdoutBytes: byteLength(result.stdout),
      stderrBytes: byteLength(result.stderr)
    });
    commandResults.push({
      command,
      exit_code: result.exitCode ?? 1,
      stdout: result.stdout,
      stderr: result.stderr
    });
  }

  const [diffStats, riskFindings] = await Promise.all([
    getDiffStat(input.cwd),
    getDiffRiskFindings(input.cwd, {
      maxDiffLines: input.config?.limits.max_diff_lines,
      forbiddenPathPatterns: input.config?.limits.forbidden_paths
    })
  ]);
  const failedCommands = commandResults
    .filter((result) => result.exit_code !== 0)
    .map((result) => result.command);
  const riskPolicy = applyRiskPolicy(riskFindings, input.config?.limits);
  const manualVerificationResults = input.plan
    ? await evaluateManualVerification({
        cwd: input.cwd,
        plan: input.plan,
        timeoutMs: input.timeoutMs
      })
    : [];

  return {
    ok: failedCommands.length === 0 && riskPolicy.blocking_risk_flags.length === 0,
    commands: commandResults,
    command_sources: commandSelections.map(({ command, source, reason }) => ({
      command,
      source,
      reason
    })),
    command_policy_results: commandSelections.map((selection) => ({
      source: selection.source,
      original_command: selection.original_command,
      command: selection.policy_action === "rejected" ? null : selection.command,
      action: selection.policy_action,
      reason: selection.policy_reason,
      blocking: selection.blocking
    })),
    failed_commands: failedCommands,
    diff_stats: diffStats,
    risk_flags: riskPolicy.risk_flags,
    blocking_risk_flags: riskPolicy.blocking_risk_flags,
    nonblocking_risk_flags: riskPolicy.nonblocking_risk_flags,
    risk_findings: riskPolicy.risk_findings,
    manual_verification_results: manualVerificationResults
  };
}

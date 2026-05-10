import { stat } from "node:fs/promises";
import path from "node:path";
import type { ImplementationPlan, ManualVerificationResult } from "../schemas/index.js";
import { runCommand } from "../utils/exec.js";
import {
  agentLoopHelpTextCheckCommand,
  diffNameOnlyCommand,
  fileTextCheckCommand
} from "./portableCommands.js";

export type ManualVerificationInstruction = {
  phase_id: string;
  phase_title: string;
  instruction: string;
};

export type ManualVerificationSubstitution = {
  instruction: ManualVerificationInstruction;
  command: string;
  successEvidence: string;
};

const MAX_MANUAL_VERIFICATION_OUTPUT_BYTES = 4_096;
const AGENT_LOOP_HELP_SUBCOMMANDS = new Set(["run", "status", "diff", "commit", "clean", "resume"]);

export async function evaluateManualVerification(input: {
  cwd: string;
  plan: ImplementationPlan;
  timeoutMs?: number;
}): Promise<ManualVerificationResult[]> {
  const instructions = manualVerificationInstructions(input.plan);
  const results: ManualVerificationResult[] = [];

  for (const instruction of instructions) {
    const decision = await substitutionForInstruction(input.cwd, instruction);
    if (!decision.substitution) {
      results.push(unresolvedResult(instruction, decision.reason));
      continue;
    }

    const commandResult = await runCommand({
      command: decision.substitution.command,
      cwd: input.cwd,
      timeoutMs: input.timeoutMs,
      maxOutputBytes: MAX_MANUAL_VERIFICATION_OUTPUT_BYTES
    });
    const exitCode = commandResult.exitCode ?? 1;
    const substituted = exitCode === 0;

    results.push({
      phase_id: instruction.phase_id,
      phase_title: instruction.phase_title,
      instruction: instruction.instruction,
      status: substituted ? "substituted" : "failed_substitute",
      command: decision.substitution.command,
      exit_code: exitCode,
      evidence: substituted
        ? decision.substitution.successEvidence
        : commandFailureEvidence(exitCode, commandResult.timedOut),
      reason: substituted
        ? "Manual verification was substituted by a deterministic command."
        : "Manual verification substitute command did not pass."
    });
  }

  return results;
}

function manualVerificationInstructions(plan: ImplementationPlan): ManualVerificationInstruction[] {
  return plan.phases.flatMap((phase) =>
    phase.manual_verification
      .map((instruction) => instruction.trim())
      .filter(Boolean)
      .map((instruction) => ({
        phase_id: phase.id,
        phase_title: phase.title,
        instruction
      }))
  );
}

async function substitutionForInstruction(
  cwd: string,
  instruction: ManualVerificationInstruction
): Promise<
  | { substitution: ManualVerificationSubstitution; reason?: never }
  | { substitution?: never; reason: string }
> {
  const textCheck = parseFileTextCheck(instruction.instruction);
  if (textCheck) {
    const unsafeReason = unsafePathReason(textCheck.filePath);
    if (unsafeReason) {
      return { reason: unsafeReason };
    }
    if (!(await isExistingFile(cwd, textCheck.filePath))) {
      return { reason: `File does not exist or is not a regular file: ${textCheck.filePath}` };
    }

    return {
      substitution: {
        instruction,
        command: fileTextCheckCommand(textCheck),
        successEvidence: textCheck.shouldContain
          ? `Matched expected text in ${textCheck.filePath}.`
          : `Confirmed expected text is absent from ${textCheck.filePath}.`
      }
    };
  }

  const diffOnlyCheck = parseDiffOnlyCheck(instruction.instruction);
  if (diffOnlyCheck) {
    const unsafeReason = unsafePathReason(diffOnlyCheck.filePath);
    if (unsafeReason) {
      return { reason: unsafeReason };
    }

    return {
      substitution: {
        instruction,
        command: diffNameOnlyCommand([diffOnlyCheck.filePath]),
        successEvidence: `Confirmed git diff --name-only contains only ${diffOnlyCheck.filePath}.`
      }
    };
  }

  const helpCheck = parseAgentLoopHelpCheck(instruction.instruction);
  if (helpCheck) {
    if (!AGENT_LOOP_HELP_SUBCOMMANDS.has(helpCheck.subcommand)) {
      return {
        reason:
          "agent-loop help substitution only supports run, status, diff, commit, clean, and resume."
      };
    }

    return {
      substitution: {
        instruction,
        command: agentLoopHelpTextCheckCommand(helpCheck.subcommand, helpCheck.text),
        successEvidence: `Help output for agent-loop ${helpCheck.subcommand} included ${JSON.stringify(
          helpCheck.text
        )}.`
      }
    };
  }

  return {
    reason: "No deterministic substitute is available for this manual verification instruction."
  };
}

type FileTextCheck = {
  filePath: string;
  text: string;
  shouldContain: boolean;
  match?: "text" | "line";
};

function parseFileTextCheck(instruction: string): FileTextCheck | null {
  const exactLinePatterns = [
    /^Open\s+(.+?)\s+and\s+confirm\s+.+?\s+reads\s+exactly\s+(?:"([^"]+)"|`([^`]+)`).*$/i,
    /^Confirm\s+(.+?)\s+.+?\s+reads\s+exactly\s+(?:"([^"]+)"|`([^`]+)`).*$/i
  ];
  const containsPatterns = [
    /^Confirm\s+(.+?)\s+contains\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i,
    /^Verify\s+(.+?)\s+includes\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i,
    /^Check\s+(.+?)\s+contains\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i
  ];
  const excludesPatterns = [
    /^Confirm\s+(.+?)\s+does\s+not\s+contain\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i,
    /^Verify\s+(.+?)\s+excludes\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i
  ];

  for (const pattern of exactLinePatterns) {
    const match = instruction.match(pattern);
    if (match) {
      return {
        filePath: match[1].trim(),
        text: quotedMatchText(match),
        shouldContain: true,
        match: "line"
      };
    }
  }

  for (const pattern of containsPatterns) {
    const match = instruction.match(pattern);
    if (match) {
      return {
        filePath: match[1].trim(),
        text: quotedMatchText(match),
        shouldContain: true
      };
    }
  }

  for (const pattern of excludesPatterns) {
    const match = instruction.match(pattern);
    if (match) {
      return {
        filePath: match[1].trim(),
        text: quotedMatchText(match),
        shouldContain: false
      };
    }
  }

  return null;
}

type DiffOnlyCheck = {
  filePath: string;
};

function parseDiffOnlyCheck(instruction: string): DiffOnlyCheck | null {
  const match = instruction.match(/^Confirm\s+the\s+diff\s+shows\s+only\s+(.+?)\s+changed\b.*$/i);
  if (!match) {
    return null;
  }
  return {
    filePath: match[1].trim()
  };
}

type AgentLoopHelpCheck = {
  subcommand: string;
  text: string;
};

function parseAgentLoopHelpCheck(instruction: string): AgentLoopHelpCheck | null {
  const patterns = [
    /^Confirm\s+agent-loop\s+(\S+)\s+--help\s+includes\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i,
    /^Verify\s+agent-loop\s+(\S+)\s+--help\s+contains\s+(?:"([^"]+)"|`([^`]+)`)\.?\s*$/i
  ];

  for (const pattern of patterns) {
    const match = instruction.match(pattern);
    if (match) {
      return {
        subcommand: match[1].toLowerCase(),
        text: quotedMatchText(match, 2)
      };
    }
  }

  return null;
}

function quotedMatchText(match: RegExpMatchArray, offset = 2): string {
  return match[offset] ?? match[offset + 1] ?? "";
}

function unsafePathReason(filePath: string): string | null {
  if (filePath.length === 0) {
    return "Empty paths are not eligible for deterministic substitution.";
  }
  if (
    path.isAbsolute(filePath) ||
    path.posix.isAbsolute(filePath) ||
    path.win32.isAbsolute(filePath)
  ) {
    return "Absolute paths are not eligible for deterministic substitution.";
  }

  const slashPath = filePath.replace(/\\/g, "/");
  if (slashPath.includes("..")) {
    return "Paths containing '..' are not eligible for deterministic substitution.";
  }

  const normalizedPath = path.posix.normalize(slashPath).replace(/^\.\//, "");
  if (normalizedPath === ".agent-loop" || normalizedPath.startsWith(".agent-loop/")) {
    return "Paths under .agent-loop/ are not eligible for deterministic substitution.";
  }

  return null;
}

async function isExistingFile(cwd: string, filePath: string): Promise<boolean> {
  try {
    const fileStat = await stat(path.join(cwd, filePath));
    return fileStat.isFile();
  } catch {
    return false;
  }
}

function unresolvedResult(
  instruction: ManualVerificationInstruction,
  reason: string
): ManualVerificationResult {
  return {
    phase_id: instruction.phase_id,
    phase_title: instruction.phase_title,
    instruction: instruction.instruction,
    status: "unresolved",
    command: null,
    exit_code: null,
    evidence: null,
    reason
  };
}

function commandFailureEvidence(exitCode: number, timedOut: boolean): string {
  if (timedOut) {
    return `Substitute command timed out with exit code ${exitCode}.`;
  }
  return `Substitute command exited with code ${exitCode}.`;
}
